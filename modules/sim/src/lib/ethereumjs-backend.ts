import { createCustomCommon, Hardfork, Mainnet } from "@ethereumjs/common";
import {
  OriginalStorageCache,
  RPCBlockChain,
  RPCStateManager,
} from "@ethereumjs/statemanager";
import { createLegacyTx } from "@ethereumjs/tx";
import type { Account, Address as EthjsAddress } from "@ethereumjs/util";
import {
  bigIntToHex,
  bytesToHex,
  createAccount,
  createAddressFromString,
  createZeroAddress,
  hexToBytes,
  unpadBytes,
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
  type TransactionAction,
  unpaidFeeError,
} from "@evmcrispr/sdk";
import {
  getAddress,
  type Hex,
  keccak256,
  numberToHex,
  zeroAddress,
} from "viem";
import {
  accessLists,
  type ListEntry,
  type Listed,
  MAX_PREFETCH_SLOTS,
} from "./access-lists";
import {
  type BalanceChange,
  checkTxGas,
  createBatchFetcher,
  estimateForkGas,
  type ForkBlock,
  type ForkCall,
  type ForkRules,
  fetchForkBlock,
  forkTransport,
  padToBytes32,
  type RpcCall,
  rawTransactionAction,
  rpcFetch,
  rulesOverTime,
  type SimBackend,
  type SimBackendOpts,
  type SimCall,
  type SimCallResult,
  type SyntheticReceipt,
  snapshotStack,
  syntheticTxHash,
  transactions,
} from "./backend";
import {
  checkSender,
  forkHistory,
  type Header,
  IncludedRevert,
} from "./history";

/**
 * RPCStateManager fetches accounts via eth_getProof, which load-balanced
 * providers reject once the pinned fork block falls more than a few blocks
 * behind head ("distance to target block exceeds maximum proof window" on
 * DRPC Optimism, seconds after forking). The VM never verifies the proof,
 * so fetch balance/nonce/code directly instead.
 */
/** What an account is asked with: its balance, its nonce and its code. */
const ACCOUNT = ["eth_getBalance", "eth_getTransactionCount", "eth_getCode"];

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
   *  and transaction hold, which an interrupted call leaves alone. */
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

  /** Holds the checkpoints open now, no call running; returns their number. */
  hold() {
    this.#held = this.#depth;
    return this.#held;
  }

  /** Reverts every checkpoint after the first `depth`. */
  async unwind(depth: number) {
    while (this.#depth > depth) await this.revert();
    this.#held = depth;
  }

  /** Called when the node is to be asked for what was not expected. */
  cold?: () => void;
  readonly #answers = new Map<string, Promise<Hex>>();
  /** What was asked for before it was needed. None when that failed. */
  readonly #expected = new Map<string, Promise<Hex | undefined>>();
  /** What the node holds at the fork's block, which does not change. The
   *  stores of EthereumJS forget what they read when a call reverts. */
  #ask(method: string, params: string[]): Promise<Hex> {
    const key = [method, ...params].join();
    let answer = this.#answers.get(key);
    if (!answer) {
      const expected = this.#expected.get(key);
      if (!expected) this.cold?.();
      answer = Promise.resolve(expected).then(
        (value) =>
          value ?? rpcFetch(this._provider, method, params, this.signal),
      );
      this.#answers.set(key, answer);
      answer.catch(() => this.#answers.delete(key));
    }
    return answer;
  }

  /** Fetches together what a list names and was not asked for yet. */
  expect(list: readonly ListEntry[]) {
    const wanted = new Map<string, RpcCall>();
    const want = (method: string, ...params: string[]) => {
      const key = [method, ...params, this._blockTag].join();
      if (!this.#answers.has(key) && !this.#expected.has(key))
        wanted.set(key, { method, params: [...params, this._blockTag] });
    };
    for (const { address } of list)
      for (const method of ACCOUNT) want(method, address.toLowerCase());
    for (const { address, storageKeys } of list)
      for (const slot of storageKeys ?? []) {
        if (wanted.size >= MAX_PREFETCH_SLOTS) break;
        want("eth_getStorageAt", address.toLowerCase(), slot);
      }
    const all = createBatchFetcher(
      this._provider,
      this.signal,
    )([...wanted.values()]).catch(() => []);
    [...wanted.keys()].forEach((key, i) => {
      this.#expected.set(
        key,
        all.then((values) => values[i]),
      );
    });
  }

  override async getAccountFromProvider(
    address: EthjsAddress,
  ): Promise<Account> {
    const params = [address.toString(), this._blockTag];
    const [balance, nonce, code] = await Promise.all(
      ACCOUNT.map((method) => this.#ask(method, params)),
    );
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
    const code = hexToBytes(await this.#ask("eth_getCode", params));
    this._caches.code?.put(address, code);
    return code;
  }

  /** A slot without its leading zeros, as EthereumJS's own state managers
   *  give it: EIP-8037 takes a slot for an empty one only when it has no
   *  bytes. */
  override async getStorage(
    address: EthjsAddress,
    key: Uint8Array,
  ): Promise<Uint8Array> {
    const cached = this._caches.storage?.get(address, key);
    if (cached !== undefined) return unpadBytes(cached);
    const params = [address.toString(), bytesToHex(key), this._blockTag];
    const value = hexToBytes(await this.#ask("eth_getStorageAt", params));
    await this.putStorage(address, key, value);
    return unpadBytes(value);
  }
}

/** The hardfork ethereumjs runs each of a fork's rules as. */
const HARDFORKS: Record<ForkRules, Hardfork> = {
  prague: Hardfork.Prague,
  osaka: Hardfork.Osaka,
  amsterdam: Hardfork.Amsterdam,
};

/** EthereumJS's EVM, with what its interface type leaves out. */
type Evm = VM["evm"] & {
  transientStorage: Record<
    "checkpoint" | "commit" | "revert" | "clear",
    () => void
  >;
  journal: {
    isWarmedAddress(address: Uint8Array): boolean;
    addWarmedAddress(address: Uint8Array): void;
  };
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
  (vm.evm as Evm).transientStorage.clear();
  // A new one: an open transaction keeps its own.
  stateManager.originalStorageCache = new OriginalStorageCache(
    stateManager.getStorage.bind(stateManager),
  );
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
  const { baseFee } = forkBlock;
  const history = forkHistory(forkBlock, {
    url: upstreamRpcUrl,
    chainId,
    blockTime: opts.blockTime,
    signal,
  });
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
    async getBlock(blockId) {
      const hash = history.hashOf(BigInt(blockId));
      return hash
        ? { hash: () => hexToBytes(hash) }
        : rpcBlockChain.getBlock(blockId);
    },
    async putBlock() {},
    shallowCopy() {
      return blockchain;
    },
  };

  let vm = await createVM({ common, stateManager, blockchain });

  const lists = accessLists(upstreamRpcUrl, numberToHex(blockTag), signal);
  /** Has what `call` reads fetched together, from the first of it that the
   *  fork does not know and while the call goes on. */
  const foresee = (call: Listed) => {
    if (!call.data || call.data === "0x") return;
    stateManager.cold = () => {
      stateManager.cold = undefined;
      void lists.ask(call).then((list) => stateManager.expect(list));
    };
  };

  // Reads must also queue behind calls. Otherwise a simultaneous storage
  // or balance request can observe a write an estimate is about to undo.
  let tail = Promise.resolve();
  function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
    const result = tail.then(async () => {
      try {
        return await run();
      } finally {
        stateManager.cold = undefined;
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

  function makeBlockContext({ number, timestamp }: Header = history.head) {
    return {
      header: {
        number,
        coinbase: createZeroAddress(),
        timestamp,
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
      history.advance(BigInt(params[0] as string));
      await setRules(await rulesAt(history.now));
      return;
    }

    if (method.endsWith("_mine") || method === "evm_increaseBlocks") {
      history.mine(BigInt((params[0] as string | undefined) ?? "0x1"));
      return;
    }

    if (method.endsWith("_setBalance")) {
      const addr = createAddressFromString(params[0] as string);
      const balance = BigInt(params[1] as string);
      await stateManager.modifyAccountFields(addr, { balance });
      return;
    }

    if (method.endsWith("_setNonce")) {
      const addr = createAddressFromString(params[0] as string);
      const nonce = BigInt(params[1] as string);
      await stateManager.modifyAccountFields(addr, { nonce });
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
    action: TransactionAction,
    hash?: Hex,
  ): Promise<SyntheticReceipt> {
    checkTxGas(rules, action.gas);

    const from = getAddress(action.from ?? zeroAddress);
    const senderAddr = createAddressFromString(from);
    const toAddr = action.to ? createAddressFromString(action.to) : undefined;
    foresee({ ...action, from, value: numberToHex(action.value ?? 0n) });
    const sender = await stateManager.getAccount(senderAddr);
    const nonce = sender?.nonce ?? 0n;
    checkSender(chainId, from, action, {
      nonce,
      balance: sender?.balance ?? 0n,
    });

    // Checked before anything runs, as a node checks it.
    const fees = chargedFees(action, baseFee);

    const gas = await transactionGas(vm, senderAddr, action);
    const limit = action.gas ?? defaultGas;
    const gasLimit = gas.available(limit);
    beginCall(vm, senderAddr, toAddr);
    await vm.evm.journal.checkpoint();
    stateManager.recording = new Map();

    const { execResult, createdAddress } = await vm.evm.runCall({
      gasPrice: fees?.gasPrice ?? 0n,
      caller: senderAddr,
      to: toAddr,
      data: action.data ? hexToBytes(action.data) : undefined,
      value: action.value ?? 0n,
      gasLimit,
      block: makeBlockContext(history.next()),
      skipBalance: true,
    });
    const failed = execResult.exceptionError;
    if (failed) {
      // Of one that fails, its block keeps the sender's nonce and the fee.
      await vm.evm.journal.revert();
      await vm.evm.journal.checkpoint();
      await stateManager.modifyAccountFields(senderAddr, { nonce: nonce + 1n });
    }
    const gasUsed = gas.used(
      failed ? { executionGasUsed: execResult.executionGasUsed } : execResult,
    );

    // runCall charges no fee: one that the transaction gives is what its
    // gas used costs, taken here, before the commit.
    if (fees) {
      const fee = gasUsed * fees.gasPrice;
      const balance =
        (await stateManager.getAccount(senderAddr))?.balance ?? 0n;
      if (balance < fee) {
        stateManager.recording = undefined;
        await vm.evm.journal.revert();
        throw unpaidFeeError(chainId, from, fee, balance);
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

    const [receipt] = history.include([
      {
        action,
        from,
        nonce,
        gasLimit: limit,
        receipt: {
          status: failed ? "reverted" : "success",
          transactionHash:
            hash ?? syntheticTxHash(action, chainId, txCounter++),
          contractAddress:
            createdAddress && !failed
              ? (createdAddress.toString() as `0x${string}`)
              : undefined,
          gasUsed,
          effectiveGasPrice: fees?.gasPrice ?? 0n,
          balanceChanges,
          logs: (failed ? [] : (execResult.logs ?? [])).map(
            ([address, topics, data], logIndex) => ({
              address: bytesToHex(address) as `0x${string}`,
              topics: topics.map((t) => bytesToHex(t) as `0x${string}`),
              data: bytesToHex(data) as `0x${string}`,
              logIndex,
            }),
          ),
        },
      },
    ]);
    if (!failed) return receipt;
    const { returnValue } = execResult;
    const revertData =
      returnValue && returnValue.length > 0
        ? (bytesToHex(returnValue) as `0x${string}`)
        : undefined;
    // The decoded on-chain reason (Error(string), Panic, custom error) is
    // self-descriptive; fall back to the generic prefix with EthereumJS's
    // internal exception kind (e.g. "revert") when there's no data.
    throw new IncludedRevert(
      describeRevertData(revertData) ?? `Transaction reverted: ${failed.error}`,
      revertData,
      receipt,
    );
  }

  const handleTransaction = (action: TransactionAction, hash?: Hex) =>
    oneAtATime(() => handleTransactionAction(action, hash));

  async function handleAction(
    action: Action,
  ): Promise<SyntheticReceipt | undefined> {
    assertNone();
    if (isRpcAction(action)) {
      if (action.method === "eth_sendRawTransaction") {
        const signed = await rawTransactionAction(action.params[0]);
        return handleTransaction(signed.action, signed.hash);
      }
      await oneAtATime(() => handleRpcAction(action.method, action.params));
      lists.cheated(action.method, action.params);
      return undefined;
    }
    if (isTransactionAction(action)) {
      return handleTransaction(action);
    }
    return undefined;
  }

  const transport = forkTransport(async ({ method, params }) => {
    const p = params ?? [];
    switch (method) {
      case "eth_call":
      case "eth_estimateGas":
        return await oneAtATime(async () => {
          const call = p[0] ?? {};
          foresee({ ...call, from: call.from ?? zeroAddress });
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
        return await (history.read(method, p) ??
          rpcFetch(upstreamRpcUrl, method, p, signal));
    }
  }, signal);

  // The open transaction has an EVM of its own, whose journal and transient
  // storage its calls share: a read meanwhile uses the fork's.
  let open:
    | {
        evm: Evm;
        originals: OriginalStorageCache;
        /** The state's checkpoints before the transaction. */
        depth: number;
        shared: SharedByCalls;
        /** What `shared` was at each open checkpoint. */
        saved: SharedByCalls[];
      }
    | undefined;
  const opening = () => {
    if (!open) throw new ErrorException("No transaction is open");
    return open;
  };
  const { assertNone, context } = transactions(
    {
      begin: (sender, to) =>
        oneAtATime(async () => {
          const own = await createVM({ common, stateManager, blockchain });
          beginCall(
            own,
            createAddressFromString(sender),
            to && createAddressFromString(to),
          );
          open = {
            evm: own.evm as Evm,
            originals: stateManager.originalStorageCache,
            depth: stateManager.hold(),
            shared: {
              origin: createAddressFromString(sender),
              gasRefund: 0n,
              selfdestruct: new Map(),
              createdAddresses: new Set(),
            },
            saved: [],
          };
        }),
      checkpoint: () =>
        oneAtATime(async () => {
          const { evm, saved, shared } = opening();
          await evm.journal.checkpoint();
          evm.transientStorage.checkpoint();
          stateManager.hold();
          saved.push(shared);
        }),
      close: (how) =>
        oneAtATime(async () => {
          const tx = opening();
          await tx.evm.journal[how]();
          tx.evm.transientStorage[how]();
          stateManager.hold();
          const before = tx.saved.pop();
          if (how === "revert" && before) tx.shared = before;
        }),
      finish: () =>
        oneAtATime(async () => {
          const { shared } = opening();
          for (const hex of shared.selfdestruct.keys()) {
            // EIP-6780: one that was there before only gave its balance.
            if (!shared.createdAddresses.has(hex)) continue;
            const address = createAddressFromString(hex);
            const balance = (await stateManager.getAccount(address))?.balance;
            await stateManager.deleteAccount(address);
            // EIP-8246: what it still holds is not burned.
            if (balance && common.isActivatedEIP(8246))
              await stateManager.putAccount(
                address,
                createAccount({ balance }),
              );
          }
          open = undefined;
        }),
      discard: () =>
        oneAtATime(async () => {
          if (open) await stateManager.unwind(open.depth);
          open = undefined;
        }),
      call: (call) =>
        oneAtATime(async () => {
          const tx = opening();
          stateManager.originalStorageCache = tx.originals;
          // The list is of a call to `to`: no help when it runs other code.
          if (!call.codeAddress)
            foresee({
              from: call.caller,
              to: call.to,
              data: call.data,
              value: numberToHex(call.value),
            });
          return transactionCall(tx, stateManager, call, makeBlockContext());
        }),
      setNonce: (address, nonce) =>
        oneAtATime(() =>
          stateManager.modifyAccountFields(createAddressFromString(address), {
            nonce,
          }),
        ),
      setBalance: (address, balance) =>
        oneAtATime(() =>
          stateManager.modifyAccountFields(createAddressFromString(address), {
            balance,
          }),
        ),
      isWarm: (address) =>
        opening().evm.journal.isWarmedAddress(hexToBytes(address)),
      warm: (address) =>
        oneAtATime(async () => {
          opening().evm.journal.addWarmedAddress(hexToBytes(address));
        }),
    },
    signal,
  );

  const opened = snapshotStack();
  const snapshot = () =>
    oneAtATime(async () => {
      assertNone();
      const saved = { rules, defaultGas };
      const counter = txCounter;
      const restoreHistory = history.snapshot();
      const restoreLists = lists.snapshot();
      const depth = stateManager.hold();
      await stateManager.checkpoint();
      stateManager.hold();
      const restore = opened(async () => {
        await stateManager.unwind(depth);
        txCounter = counter;
        restoreHistory();
        restoreLists();
        await setRules(saved);
      });
      return () => oneAtATime(restore);
    });

  return { transport, handleAction, snapshot, simContext: context };
}

/** What the calls of a transaction share besides the EVM's own stores. */
interface SharedByCalls {
  origin: EthjsAddress;
  gasRefund: bigint;
  selfdestruct: Map<`0x${string}`, `0x${string}`>;
  createdAddresses: Set<`0x${string}`>;
}

/** One call of an open transaction. It runs below the top level, where a
 * contract's own calls do: the EVM takes a top-level one for a whole
 * transaction, and clears the transient storage after it. */
async function transactionCall(
  tx: { evm: Evm; shared: SharedByCalls },
  stateManager: RPCStateManager,
  { caller, to, codeAddress, data, value, gas, isStatic }: SimCall,
  block: { header: any },
): Promise<SimCallResult> {
  const { evm, shared } = tx;
  const target = createAddressFromString(to);
  // Warm before the call starts: one that fails leaves them so.
  evm.journal.addWarmedAddress(hexToBytes(caller));
  evm.journal.addWarmedAddress(target.bytes);
  const runs = codeAddress ? createAddressFromString(codeAddress) : target;
  evm.journal.addWarmedAddress(runs.bytes);
  const code = bytesToHex(await stateManager.getCode(runs));
  if (code.startsWith("0xef0100"))
    evm.journal.addWarmedAddress(hexToBytes(`0x${code.slice(8, 48)}`));
  // The counter goes on from the earlier calls': below zero, an SSTORE that
  // takes back their refund would fail.
  const carryRefund = (message: {
    gasRefund: bigint;
    _codeAddress?: EthjsAddress;
  }) => {
    evm.events?.off("beforeMessage", carryRefund);
    message.gasRefund = shared.gasRefund;
    // `runCall` takes no other code address than `to`.
    if (codeAddress) message._codeAddress = runs;
  };
  evm.events?.on("beforeMessage", carryRefund);
  // State gas that an earlier call was given back is not this one's to spend.
  evm.stateGasReservoir = 0n;
  const { execResult } = await evm.runCall({
    origin: shared.origin,
    caller: createAddressFromString(caller),
    to: target,
    delegatecall: !!codeAddress,
    data: hexToBytes(data),
    value,
    gasLimit: gas,
    isStatic,
    depth: 1,
    selfdestruct: new Map(shared.selfdestruct),
    createdAddresses: new Set(shared.createdAddresses),
    block,
  });
  const error = execResult.exceptionError;
  const returnData = bytesToHex(execResult.returnValue);
  const result = { returnData, gasUsed: execResult.executionGasUsed };
  if (error)
    return {
      ...result,
      success: false,
      gasRefund: 0n,
      logs: [],
      error: describeRevertData(returnData) ?? error.error,
    };
  const gasRefund = execResult.gasRefund ?? shared.gasRefund;
  tx.shared = {
    origin: shared.origin,
    gasRefund,
    selfdestruct: execResult.selfdestruct ?? shared.selfdestruct,
    createdAddresses: execResult.createdAddresses ?? shared.createdAddresses,
  };
  return {
    ...result,
    success: true,
    gasRefund: gasRefund - shared.gasRefund,
    logs: (execResult.logs ?? []).map(([address, topics, data]) => ({
      address: bytesToHex(address),
      topics: topics.map((t) => bytesToHex(t)),
      data: bytesToHex(data),
    })),
  };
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
