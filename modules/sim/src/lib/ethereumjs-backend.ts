import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common";
import { RPCBlockChain, RPCStateManager } from "@ethereumjs/statemanager";
import { createLegacyTx } from "@ethereumjs/tx";
import type { Account, Address as EthjsAddress } from "@ethereumjs/util";
import {
  bigIntToHex,
  bytesToHex,
  createAccount,
  createAddressFromString,
  createZeroAddress,
  hexToBytes,
} from "@ethereumjs/util";
import type { VM } from "@ethereumjs/vm";
import { createVM, estimateTxGasDimensions } from "@ethereumjs/vm";
import {
  type Action,
  chargedFees,
  describeRevertData,
  ErrorException,
  isRpcAction,
  isTransactionAction,
  RevertError,
  unpaidFeeError,
} from "@evmcrispr/sdk";
import { custom, getAddress, keccak256 } from "viem";
import {
  type BalanceChange,
  checkTxGas,
  estimateForkGas,
  type ForkBlock,
  type ForkCall,
  type ForkRules,
  fetchForkBlock,
  forkBlocks,
  padToBytes32,
  rawTransactionAction,
  rpcFetch,
  rulesOverTime,
  type SimBackend,
  type SimBackendOpts,
  type SyntheticReceipt,
  snapshotStack,
  syntheticTxHash,
} from "./backend";

/**
 * RPCStateManager fetches accounts via eth_getProof, which load-balanced
 * providers reject once the pinned fork block falls more than a few blocks
 * behind head ("distance to target block exceeds maximum proof window" on
 * DRPC Optimism, seconds after forking). The VM never verifies the proof,
 * so fetch balance/nonce/code directly instead.
 */
class ProofFreeStateManager extends RPCStateManager {
  signal?: AbortSignal;
  /** While a transaction runs: each account's balance before the first
   *  write to it. Every change of an account, whether a call's value, a
   *  selfdestruct or a fee, is written through `putAccount` or
   *  `deleteAccount`, so these are all the accounts it can have changed. */
  recording?: Map<string, { address: EthjsAddress; before: bigint }>;

  async #record(address: EthjsAddress) {
    const key = address.toString();
    if (!this.recording || this.recording.has(key)) return;
    const before = (await this.getAccount(address))?.balance ?? 0n;
    this.recording.set(key, { address, before });
  }

  override async putAccount(
    address: EthjsAddress,
    account?: Account,
  ): Promise<void> {
    await this.#record(address);
    return super.putAccount(address, account);
  }

  override async deleteAccount(address: EthjsAddress): Promise<void> {
    await this.#record(address);
    return super.deleteAccount(address);
  }

  // An upstream exception can interrupt runCall inside any number of
  // nested calls, before EthereumJS closes their checkpoints.
  #depth = 0;
  /** The checkpoints that are no call's: what the backend's open snapshots
   *  hold, which an interrupted call leaves alone. */
  #held = 0;

  override async checkpoint() {
    await super.checkpoint();
    this.#depth++;
  }

  override async commit() {
    await super.commit();
    this.#depth--;
  }

  override async revert() {
    await super.revert();
    this.#depth--;
  }

  async discardOpenCalls() {
    if (this.#depth === this.#held) return false;
    this.recording = undefined;
    while (this.#depth > this.#held) await this.revert();
    return true;
  }

  /** Opens a checkpoint outside any call; returns what goes back to it,
   *  through every checkpoint opened since. */
  async hold() {
    const held = this.#held;
    await this.checkpoint();
    this.#held = this.#depth;
    return async () => {
      while (this.#depth > held) await this.revert();
      this.#held = held;
    };
  }

  override async getAccountFromProvider(
    address: EthjsAddress,
  ): Promise<Account> {
    const params = [address.toString(), this._blockTag];
    const [balance, nonce, code] = await Promise.all([
      rpcFetch(this._provider, "eth_getBalance", params, this.signal),
      rpcFetch(this._provider, "eth_getTransactionCount", params, this.signal),
      rpcFetch(this._provider, "eth_getCode", params, this.signal),
    ]);
    return createAccount({
      balance: BigInt(balance),
      nonce: BigInt(nonce),
      codeHash: hexToBytes(keccak256(code as `0x${string}`)),
    });
  }

  // RPCStateManager reads code and storage with a plain fetch: no time
  // limit, deaf to a cancelled run, and a node's error taken for an answer.
  override async getCode(address: EthjsAddress): Promise<Uint8Array> {
    const cached = this._caches.code?.get(address)?.code;
    if (cached !== undefined) return cached;
    const params = [address.toString(), this._blockTag];
    const code = hexToBytes(
      await rpcFetch(this._provider, "eth_getCode", params, this.signal),
    );
    this._caches.code?.put(address, code);
    return code;
  }

  override async getStorage(
    address: EthjsAddress,
    key: Uint8Array,
  ): Promise<Uint8Array> {
    if (this._caches.storage?.get(address, key) !== undefined)
      return super.getStorage(address, key);
    const params = [address.toString(), bytesToHex(key), this._blockTag];
    const value = hexToBytes(
      await rpcFetch(this._provider, "eth_getStorageAt", params, this.signal),
    );
    await this.putStorage(address, key, value);
    return value;
  }
}

/** The hardfork ethereumjs runs each of a fork's rules as. */
const HARDFORKS: Record<ForkRules, Hardfork> = {
  prague: Hardfork.Prague,
  osaka: Hardfork.Osaka,
  amsterdam: Hardfork.Amsterdam,
};

/** runCall only meters execution. Charge the intrinsic cost before
 * entry, then apply the refund cap and calldata floor on exit. */
async function transactionGas(
  vm: VM,
  sender: EthjsAddress,
  tx: { to?: ForkCall["to"]; data?: ForkCall["data"]; value?: bigint },
) {
  const { to, data, value } = tx;
  const unsigned = createLegacyTx({ to, data, value }, { common: vm.common });
  const { intrinsicRegular, minimumGasLimit, floor } =
    await estimateTxGasDimensions(vm, unsigned, { sender });
  return {
    available(limit: bigint) {
      if (limit < minimumGasLimit)
        throw new RevertError("gas below the transaction cost");
      return limit - intrinsicRegular;
    },
    used(result: { executionGasUsed: bigint; gasRefund?: bigint }) {
      const cost = intrinsicRegular + result.executionGasUsed;
      const cap = cost / vm.common.param("maxRefundQuotient");
      const refund = result.gasRefund ?? 0n;
      const charged = cost - (refund < cap ? refund : cap);
      return charged < floor ? floor : charged;
    },
  };
}

/** We use runCall directly, so perform the transaction setup normally
 * done by runTx. A previous read or estimate cannot warm a later call's
 * storage or determine its original values for SSTORE. */
function beginCall(vm: VM, from: EthjsAddress, to?: EthjsAddress) {
  const { journal, precompiles, stateManager } = vm.evm;
  journal.cleanJournal();
  stateManager.originalStorageCache.clear();
  for (const address of precompiles.keys())
    journal.addAlwaysWarmAddress(address);
  journal.addAlwaysWarmAddress(from.toString());
  if (to) journal.addAlwaysWarmAddress(to.toString());
  // The backend's block context uses the zero address as coinbase.
  journal.addAlwaysWarmAddress(createZeroAddress().toString());
}

export async function createEthereumJSBackend(
  opts: SimBackendOpts,
): Promise<SimBackend> {
  const { upstreamRpcUrl, chainId, signal } = opts;

  const forkBlock = await fetchForkBlock(
    upstreamRpcUrl,
    opts.blockNumber !== undefined ? BigInt(opts.blockNumber) : "latest",
    signal,
  );
  const blockTag = forkBlock.number;
  let currentBlockNumber = blockTag;
  let timestampOffset = 0n;
  const { timestamp: baseTimestamp, baseFee } = forkBlock;
  const blocks = forkBlocks(forkBlock, upstreamRpcUrl, signal);
  const rulesAt = rulesOverTime(upstreamRpcUrl, forkBlock, signal);
  let { rules, defaultGas } = forkBlock;
  const prevRandao = hexToBytes(forkBlock.prevRandao);

  // The forked chain's rules at the forked block (Prague at least, so calls
  // to EOAs carrying a 0xef0100 delegation designator resolve to the
  // delegate's code), on the forked chain's id: CHAINID answers it, so what
  // is signed over the chain (EIP-712 domains, permits) checks as it would
  // there.
  const common = createCustomCommon({ chainId }, Mainnet, {
    hardfork: HARDFORKS[rules],
  });

  const stateManager = new ProofFreeStateManager({
    provider: upstreamRpcUrl,
    blockTag,
    common,
  });
  stateManager.signal = signal;

  const rpcBlockChain = new RPCBlockChain(upstreamRpcUrl);
  type MockBlockchain = {
    getBlock(blockId: number): Promise<{ hash(): Uint8Array }>;
    putBlock(block: unknown): Promise<void>;
    shallowCopy(): MockBlockchain;
  };
  const blockchain: MockBlockchain = {
    getBlock: rpcBlockChain.getBlock.bind(rpcBlockChain),
    async putBlock() {},
    shallowCopy() {
      return blockchain;
    },
  };

  let vm = await createVM({ common, stateManager, blockchain });

  // Reads must also queue behind calls. Otherwise a simultaneous storage
  // or balance request can observe a write an estimate is about to undo.
  let tail = Promise.resolve();
  function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
    const result = tail.then(async () => {
      try {
        return await run();
      } finally {
        if (await stateManager.discardOpenCalls()) {
          // A call was interrupted. Its EVM also holds transient storage,
          // warm addresses and the unfinished call stack.
          vm = await createVM({ common, stateManager, blockchain });
        }
      }
    });
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function getCurrentTimestamp(): bigint {
    return baseTimestamp + timestampOffset;
  }

  function makeBlockContext() {
    return {
      header: {
        number: currentBlockNumber,
        coinbase: createZeroAddress(),
        timestamp: getCurrentTimestamp(),
        difficulty: 0n,
        // What a contract reads of the forked block (GASLIMIT, PREVRANDAO,
        // BLOBBASEFEE, SLOTNUM); transactions are not capped by its gas limit.
        prevRandao,
        gasLimit: forkBlock.gasLimit,
        baseFeePerGas: baseFee,
        getBlobGasPrice: () => forkBlock.blobBaseFee,
        slotNumber: forkBlock.slotNumber,
      },
    };
  }

  async function setRules(to: Pick<ForkBlock, "rules" | "defaultGas">) {
    if (to.rules === rules) return;
    // The EVM sets up what a hardfork needs only when created.
    common.setHardfork(HARDFORKS[to.rules]);
    vm = await createVM({ common, stateManager, blockchain });
    ({ rules, defaultGas } = to);
  }

  async function handleRpcAction(
    method: string,
    params: unknown[],
  ): Promise<void> {
    if (method === "evm_increaseTime") {
      const seconds = BigInt(params[0] as string);
      timestampOffset += seconds;
      await setRules(await rulesAt(getCurrentTimestamp()));
      return;
    }

    if (method.endsWith("_mine") || method === "evm_increaseBlocks") {
      currentBlockNumber += BigInt((params[0] as string | undefined) ?? "0x1");
      blocks.remember(currentBlockNumber, getCurrentTimestamp());
      return;
    }

    if (method.endsWith("_setBalance")) {
      const addr = createAddressFromString(params[0] as string);
      const balance = BigInt(params[1] as string);
      await stateManager.modifyAccountFields(addr, { balance });
      return;
    }

    if (method.endsWith("_setCode")) {
      const addr = createAddressFromString(params[0] as string);
      const code = hexToBytes(params[1] as `0x${string}`);
      await stateManager.putCode(addr, code);
      return;
    }

    if (method.endsWith("_setStorageAt")) {
      const addr = createAddressFromString(params[0] as string);
      const key = padToBytes32(hexToBytes(params[1] as `0x${string}`));
      const value = padToBytes32(hexToBytes(params[2] as `0x${string}`));
      await stateManager.putStorage(addr, key, value);
      return;
    }

    throw new ErrorException(
      `Unsupported RPC method in ethereumjs mode: ${method}`,
    );
  }

  let txCounter = 0;

  async function handleTransactionAction(
    action: Action,
  ): Promise<SyntheticReceipt | undefined> {
    if (!isTransactionAction(action)) return undefined;
    checkTxGas(rules, action.gas);

    const senderAddr = action.from
      ? createAddressFromString(action.from)
      : createZeroAddress();

    const toAddr = action.to ? createAddressFromString(action.to) : undefined;

    // Checked before anything runs, as a node checks it.
    const fees = chargedFees(action, baseFee);

    const gas = await transactionGas(vm, senderAddr, action);
    const gasLimit = gas.available(action.gas ?? defaultGas);
    beginCall(vm, senderAddr, toAddr);
    await vm.evm.journal.checkpoint();
    stateManager.recording = new Map();

    // Honor an explicit nonce override (--nonce): adopt it as the account
    // nonce so CREATE addresses derive from it. Real nodes reject gaps; the
    // sim instead accepts whatever the user pinned.
    if (action.nonce !== undefined) {
      await stateManager.modifyAccountFields(senderAddr, {
        nonce: BigInt(action.nonce),
      });
    }

    const result = await vm.evm.runCall({
      gasPrice: fees?.gasPrice ?? 0n,
      caller: senderAddr,
      to: toAddr,
      data: action.data ? hexToBytes(action.data) : undefined,
      value: action.value ?? 0n,
      gasLimit,
      block: makeBlockContext(),
      skipBalance: true,
    });

    if (result.execResult.exceptionError) {
      stateManager.recording = undefined;
      await vm.evm.journal.revert();
      const returnValue = result.execResult.returnValue;
      const revertData =
        returnValue && returnValue.length > 0
          ? (bytesToHex(returnValue) as `0x${string}`)
          : undefined;
      // The decoded on-chain reason (Error(string), Panic, custom error) is
      // self-descriptive; fall back to the generic prefix with EthereumJS's
      // internal exception kind (e.g. "revert") when there's no data.
      const reason = describeRevertData(revertData);
      throw new RevertError(
        reason ??
          `Transaction reverted: ${result.execResult.exceptionError.error}`,
        revertData,
      );
    }

    const gasUsed = gas.used(result.execResult);

    // runCall charges no fee: one that the transaction gives is what its
    // gas used costs, taken here, before the commit.
    if (fees) {
      const fee = gasUsed * fees.gasPrice;
      const balance =
        (await stateManager.getAccount(senderAddr))?.balance ?? 0n;
      if (balance < fee) {
        stateManager.recording = undefined;
        await vm.evm.journal.revert();
        throw unpaidFeeError(
          chainId,
          getAddress(senderAddr.toString()),
          fee,
          balance,
        );
      }
      await stateManager.modifyAccountFields(senderAddr, {
        balance: balance - fee,
      });
    }

    // runCall already bumped the sender nonce (depth-0 behavior mirroring a
    // real tx), so the journal commit persists it — no manual increment.
    await vm.evm.journal.commit();
    const recorded = stateManager.recording;
    stateManager.recording = undefined;
    const balanceChanges: BalanceChange[] = [];
    for (const { address, before } of recorded?.values() ?? []) {
      const after = (await stateManager.getAccount(address))?.balance ?? 0n;
      if (after !== before)
        balanceChanges.push({
          address: address.toString() as `0x${string}`,
          before,
          after,
        });
    }

    return {
      status: "success",
      blockNumber: currentBlockNumber,
      transactionHash: syntheticTxHash(action, chainId, txCounter++),
      contractAddress: result.createdAddress
        ? (result.createdAddress.toString() as `0x${string}`)
        : undefined,
      gasUsed,
      balanceChanges,
      logs: (result.execResult.logs ?? []).map(
        ([address, topics, data], logIndex) => ({
          address: bytesToHex(address) as `0x${string}`,
          topics: topics.map((t) => bytesToHex(t) as `0x${string}`),
          data: bytesToHex(data) as `0x${string}`,
          logIndex,
        }),
      ),
    };
  }

  const handleTransaction = (action: Action) =>
    oneAtATime(() => handleTransactionAction(action));

  async function handleAction(
    action: Action,
  ): Promise<SyntheticReceipt | undefined> {
    if (isRpcAction(action)) {
      if (action.method === "eth_sendRawTransaction")
        return handleTransaction(await rawTransactionAction(action.params[0]));
      await oneAtATime(() => handleRpcAction(action.method, action.params));
      return undefined;
    }
    if (isTransactionAction(action)) {
      return handleTransaction(action);
    }
    return undefined;
  }

  const transport = custom({
    async request({ method, params }: { method: string; params?: any[] }) {
      const p = params ?? [];
      switch (method) {
        case "eth_call":
        case "eth_estimateGas":
          return await oneAtATime(async () => {
            const call = p[0] ?? {};
            const limit = BigInt(call.gas ?? defaultGas);
            const block = makeBlockContext();
            if (method === "eth_call")
              return bytesToHex(
                (await readCall(vm, stateManager, call, block, limit))
                  .returnValue,
              );
            const sender = call.from
              ? createAddressFromString(call.from)
              : createZeroAddress();
            const gas = await transactionGas(vm, sender, {
              ...call,
              value: BigInt(call.value ?? 0n),
            });
            return estimateForkGas(limit, async (candidate) => {
              const result = await readCall(
                vm,
                stateManager,
                call,
                block,
                gas.available(candidate),
              );
              return gas.used(result);
            });
          });
        case "eth_getBalance":
          return oneAtATime(() => handleGetBalance(stateManager, p));
        case "eth_getCode":
          return oneAtATime(() => handleGetCode(stateManager, p));
        case "eth_getStorageAt":
          return oneAtATime(() => handleGetStorageAt(stateManager, p));
        case "eth_blobBaseFee":
          return bigIntToHex(forkBlock.blobBaseFee);
        case "eth_getBlockByNumber":
          return blocks.read(p, currentBlockNumber, getCurrentTimestamp());
        case "eth_blockNumber":
          return bigIntToHex(currentBlockNumber);
        case "eth_chainId":
          return bigIntToHex(BigInt(chainId));
        case "eth_getTransactionCount":
          return oneAtATime(async () => {
            const account = await stateManager.getAccount(
              createAddressFromString(p[0]),
            );
            return bigIntToHex(account?.nonce ?? 0n);
          });
        default:
          return await rpcFetch(upstreamRpcUrl, method, p, signal);
      }
    },
  });

  const opened = snapshotStack();
  const snapshot = () =>
    oneAtATime(async () => {
      const saved = { rules, defaultGas };
      const at = { currentBlockNumber, timestampOffset, txCounter };
      const restoreBlocks = blocks.snapshot();
      const restoreState = await stateManager.hold();
      const restore = opened(async () => {
        await restoreState();
        ({ currentBlockNumber, timestampOffset, txCounter } = at);
        restoreBlocks();
        await setRules(saved);
      });
      return () => oneAtATime(restore);
    });

  return { transport, handleAction, snapshot };
}

async function readCall(
  vm: VM,
  stateManager: RPCStateManager,
  callObj: ForkCall,
  blockContext: ReturnType<() => { header: any }>,
  gasLimit: bigint,
) {
  const caller = callObj.from
    ? createAddressFromString(callObj.from)
    : createZeroAddress();
  const to = callObj.to ? createAddressFromString(callObj.to) : undefined;
  beginCall(vm, caller, to);
  await stateManager.checkpoint();
  try {
    const result = await vm.evm.runCall({
      caller,
      to,
      data: callObj.data ? hexToBytes(callObj.data) : undefined,
      value: callObj.value ? BigInt(callObj.value) : 0n,
      gasLimit,
      block: blockContext,
      skipBalance: true,
    });
    if (result.execResult.exceptionError) {
      const returnValue = result.execResult.returnValue;
      const revertData =
        returnValue && returnValue.length > 0
          ? (bytesToHex(returnValue) as `0x${string}`)
          : undefined;
      const reason = describeRevertData(revertData);
      throw new RevertError(
        reason ??
          `execution reverted: ${result.execResult.exceptionError.error}`,
        revertData,
      );
    }
    return result.execResult;
  } finally {
    await stateManager.revert();
  }
}

async function handleGetBalance(
  stateManager: RPCStateManager,
  params: any[],
): Promise<string> {
  const addr = createAddressFromString(params[0]);
  const account = await stateManager.getAccount(addr);
  return account ? bigIntToHex(account.balance) : "0x0";
}

async function handleGetCode(
  stateManager: RPCStateManager,
  params: any[],
): Promise<string> {
  const addr = createAddressFromString(params[0]);
  const code = await stateManager.getCode(addr);
  return bytesToHex(code);
}

async function handleGetStorageAt(
  stateManager: RPCStateManager,
  params: any[],
): Promise<string> {
  const addr = createAddressFromString(params[0]);
  const key = padToBytes32(hexToBytes(params[1]));
  const value = await stateManager.getStorage(addr, key);
  // SSTORE keeps only the significant bytes. RPC exposes a full word.
  return bytesToHex(padToBytes32(value));
}
