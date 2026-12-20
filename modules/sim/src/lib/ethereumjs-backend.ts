import { createCustomCommon, Mainnet } from "@ethereumjs/common";
import type { EVM, InterpreterStep, Message } from "@ethereumjs/evm";
import { RPCBlockChain, RPCStateManager } from "@ethereumjs/statemanager";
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
import { createVM } from "@ethereumjs/vm";
import {
  type Action,
  chargedFees,
  describeRevertData,
  ErrorException,
  isRpcAction,
  isTransactionAction,
  type ModuleActionSimCtx,
  RevertError,
  type SimStateChanges,
  type SimStep,
  unpaidFeeError,
} from "@evmcrispr/sdk";
import { custom, getAddress, type Hex, keccak256 } from "viem";
import {
  type BalanceChange,
  checkFrameGasPrice,
  checkTxGas,
  type ForkRules,
  fetchForkBlock,
  padToBytes32,
  rawTransactionAction,
  resolveLatestBlockNumber,
  rpcFetch,
  rulesOverTime,
  type SimBackend,
  type SimBackendOpts,
  type SyntheticReceipt,
  syntheticTxHash,
} from "./backend";
import {
  customOpcodes,
  freeOpcodes,
  HARDFORKS,
  type OpcodeSlot,
} from "./ethereumjs-opcodes";
import {
  HEGOTA_COST_PER_STATE_BYTE,
  withFrameSchedule,
} from "./hegota-schedule";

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

  /** Since a module action's first checkpoint: each account's balance and
   *  code hash, and each slot's value, before their first write
   *  (`stateChanges`). */
  trace?: {
    accounts: Map<
      string,
      { address: EthjsAddress; balance: bigint; code: Hex }
    >;
    slots: Map<string, { address: EthjsAddress; key: Uint8Array; before: Hex }>;
  };

  async #traceAccount(address: EthjsAddress) {
    const key = address.toString();
    if (!this.trace || this.trace.accounts.has(key)) return;
    const account = await this.getAccount(address);
    // The code itself, hashed: putCode caches code without updating the
    // account's codeHash (a CREATE goes through putCode alone).
    this.trace.accounts.set(key, {
      address,
      balance: account?.balance ?? 0n,
      code: keccak256(await this.getCode(address)),
    });
  }

  override async putAccount(
    address: EthjsAddress,
    account?: Account,
  ): Promise<void> {
    await this.#record(address);
    await this.#traceAccount(address);
    return super.putAccount(address, account);
  }

  override async deleteAccount(address: EthjsAddress): Promise<void> {
    await this.#record(address);
    await this.#traceAccount(address);
    return super.deleteAccount(address);
  }

  override async putCode(
    address: EthjsAddress,
    value: Uint8Array,
  ): Promise<void> {
    await this.#traceAccount(address);
    return super.putCode(address, value);
  }

  override async putStorage(
    address: EthjsAddress,
    key: Uint8Array,
    value: Uint8Array,
  ): Promise<void> {
    const id = `${address.toString()}:${bytesToHex(key)}`;
    if (this.trace && !this.trace.slots.has(id)) {
      const before = bytesToHex(
        padToBytes32(await this.getStorage(address, key)),
      ) as Hex;
      this.trace.slots.set(id, { address, key, before });
    }
    return super.putStorage(address, key, value);
  }

  /** RPCStateManager's commit (ethereumjs 10.1.3) commits only the account
   *  cache: the storage and code caches keep every committed checkpoint's
   *  diff, so a later revert pops an inner call's diff instead of its own
   *  and keeps what it should undo (the writes of a call that reverts after
   *  a call of its own committed). Commit every cache, as checkpoint and
   *  revert do. */
  override async commit(): Promise<void> {
    this._caches.commit();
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

  /** A slot as ethereumjs's own state managers return it: leading zeros
   *  stripped, an empty slot empty. EIP-8037's SSTORE state gas sees a slot
   *  as empty (charging the new slot) only when it is. */
  override async getStorage(
    address: EthjsAddress,
    key: Uint8Array,
  ): Promise<Uint8Array> {
    const cached = this._caches.storage?.get(address, key);
    if (cached !== undefined) return unpadBytes(cached);
    const params = [address.toString(), bytesToHex(key), this._blockTag];
    const value = hexToBytes(
      await rpcFetch(this._provider, "eth_getStorageAt", params, this.signal),
    );
    // Kept as read: it is no write for the trace.
    await super.putStorage(address, key, value);
    return unpadBytes(value);
  }
}

/** The runs on each state, one after another: a run opens a checkpoint on
 *  it and reverts or commits it, so two at once (the views a
 *  suggestion reads together) would close each other's. */
const queues = new WeakMap<object, Promise<unknown>>();
function oneAtATime<T>(state: object, run: () => Promise<T>): Promise<T> {
  const result = (queues.get(state) ?? Promise.resolve()).then(run, run);
  queues.set(
    state,
    result.catch(() => {}),
  );
  return result;
}

/** What a transaction pays before it runs, its calldata aside: 21,000
 *  until Amsterdam, then the base cost of EIP-2780 (12,000), with the
 *  recipient's access (3,000) and the value it is sent (6,000) when it is
 *  another account. */
function baseTxGas(
  rules: ForkRules,
  action: { from?: string; to?: string; value?: bigint },
): bigint {
  if (rules !== "amsterdam") return 21_000n;
  const other =
    action.to !== undefined &&
    action.to.toLowerCase() !== action.from?.toLowerCase();
  return (
    12_000n +
    (other ? 3_000n : 0n) +
    (other && (action.value ?? 0n) > 0n ? 6_000n : 0n)
  );
}

export async function createEthereumJSBackend(
  opts: SimBackendOpts,
): Promise<SimBackend> {
  const { upstreamRpcUrl, chainId, signal } = opts;

  const blockTag: bigint | "earliest" = opts.blockNumber
    ? BigInt(opts.blockNumber)
    : await resolveLatestBlockNumber(upstreamRpcUrl, signal);

  let currentBlockNumber = typeof blockTag === "bigint" ? blockTag : 0n;
  let timestampOffset = 0n;

  const forkBlock = await fetchForkBlock(
    upstreamRpcUrl,
    currentBlockNumber,
    signal,
  );
  const { timestamp: baseTimestamp, baseFee } = forkBlock;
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

  // A module action's simulation adds opcodes for the calls it runs.
  const opcodeSlot: OpcodeSlot = {};
  const newVM = () =>
    createVM({
      common,
      stateManager,
      blockchain,
      evmOpts: { customOpcodes: customOpcodes(common, opcodeSlot) },
    });
  let vm = await newVM();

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

  async function handleRpcAction(
    method: string,
    params: unknown[],
  ): Promise<void> {
    if (method === "evm_increaseTime") {
      const seconds = BigInt(params[0] as string);
      timestampOffset += seconds;
      const now = await rulesAt(getCurrentTimestamp());
      if (now.rules !== rules)
        // A new VM over the same state, between runs: the EVM sets up what
        // a hardfork needs (Amsterdam's access list) only when created.
        await oneAtATime(stateManager, async () => {
          common.setHardfork(HARDFORKS[now.rules]);
          vm = await newVM();
          ({ rules, defaultGas } = now);
        });
      return;
    }

    if (method.endsWith("_mine") || method === "evm_increaseBlocks") {
      const blocks = BigInt(params[0] as string);
      currentBlockNumber += blocks;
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

    // Honor an explicit nonce override (--nonce): adopt it as the account
    // nonce so CREATE addresses derive from it. Real nodes reject gaps; the
    // sim instead accepts whatever the user pinned.
    if (action.nonce !== undefined) {
      await stateManager.modifyAccountFields(senderAddr, {
        nonce: BigInt(action.nonce),
      });
    }

    // Checked before anything runs, as a node checks it.
    const fees = chargedFees(action, baseFee);

    await vm.evm.journal.checkpoint();
    stateManager.recording = new Map();

    const result = await vm.evm.runCall({
      gasPrice: fees?.gasPrice ?? 0n,
      caller: senderAddr,
      to: toAddr,
      data: action.data ? hexToBytes(action.data) : undefined,
      value: action.value ?? 0n,
      gasLimit: action.gas ?? defaultGas,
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

    // A call's execution gas, plus what a transaction pays before it
    // runs: the base cost and its calldata, counted at the dearer rate.
    const gasUsed =
      result.execResult.executionGasUsed +
      baseTxGas(rules, action) +
      16n * BigInt(action.data ? (action.data.length - 2) / 2 : 0);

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
      transactionHash: syntheticTxHash(action, txCounter++),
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
    oneAtATime(stateManager, () => handleTransactionAction(action));

  async function handleAction(
    action: Action,
  ): Promise<SyntheticReceipt | undefined> {
    if (isRpcAction(action)) {
      if (action.method === "eth_sendRawTransaction")
        return handleTransaction(await rawTransactionAction(action.params[0]));
      await handleRpcAction(action.method, action.params);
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
          return await oneAtATime(stateManager, () =>
            handleEthCall(vm, stateManager, p, makeBlockContext(), defaultGas),
          );
        case "eth_getBalance":
          return await handleGetBalance(stateManager, p);
        case "eth_getCode":
          return await handleGetCode(stateManager, p);
        case "eth_getStorageAt":
          return await handleGetStorageAt(stateManager, p);
        case "eth_blockNumber":
          return bigIntToHex(currentBlockNumber);
        case "eth_chainId":
          return bigIntToHex(BigInt(chainId));
        case "eth_getTransactionCount":
          // Pin to the fork block: upstream may have advanced past it, and
          // CREATE-address predictions must match the nonce the fork's state
          // was seeded with. Deliberately frozen (in-fork txs don't show up) —
          // callers layer their own offset for queued deployments.
          return await rpcFetch(
            upstreamRpcUrl,
            method,
            [
              p[0],
              typeof blockTag === "bigint" ? bigIntToHex(blockTag) : blockTag,
            ],
            signal,
          );
        default:
          return await rpcFetch(upstreamRpcUrl, method, p, signal);
      }
    },
  });

  const address = (a: string) => createAddressFromString(a);

  function simContext(
    action: Action,
    { report }: Pick<ModuleActionSimCtx, "report">,
  ): ModuleActionSimCtx {
    // Restore any enclosing trace when this context's last checkpoint
    // closes. Its transaction still owns the journal and original slots.
    let enclosingTrace: typeof stateManager.trace;
    let depth = 0;
    const closed = () => {
      if (--depth === 0) stateManager.trace = enclosingTrace;
    };
    // Creating a context can overlap another run. Start the action only
    // inside oneAtATime, keeping any explicit pre-warming local until then.
    const pendingWarm = new Map<string, Uint8Array>();
    let journal: EVM["journal"] | undefined;
    function begin() {
      if (journal) return journal;
      journal = vm.evm.journal as EVM["journal"];
      // runCall keeps both caches across calls. Reset them once at the
      // transaction boundary, never inside another open checkpoint.
      if (!stateManager.trace) {
        journal.cleanJournal();
        stateManager.originalStorageCache.clear();
      }
      for (const bytes of pendingWarm.values()) journal.addWarmedAddress(bytes);
      pendingWarm.clear();
      return journal;
    }
    return {
      chainId,
      blockNumber: currentBlockNumber,
      timestamp: getCurrentTimestamp(),
      baseFee,
      blockHash:
        currentBlockNumber === blockTag ? forkBlock.blockHash : undefined,
      transactionHash: syntheticTxHash(action, txCounter++),
      report,
      call(request) {
        // A call switches the EVM's shared rules (EIPs, and on the Hegota
        // devnet its hardfork and parameters) until it ends: calls are run
        // one at a time, or one would restore the other's.
        return oneAtATime(stateManager, () => runOne(request));
        async function runOne({
          caller,
          to,
          data,
          value,
          gas,
          gasPrice,
          isStatic,
          transferLogs,
          schedule,
          priorGasRefund,
          stateGas,
          observe,
        }: Parameters<ModuleActionSimCtx["call"]>[0]) {
          const journal = begin();
          checkFrameGasPrice(gasPrice);
          opcodeSlot.failure = undefined;
          // EthereumJS charges top-level transfers directly against its
          // reservoir, bypassing the interpreter's frame-pool check.
          if (schedule === "proof" && value > 0n) {
            const failed = (gasUsed: bigint, error: string) => ({
              success: false,
              gasUsed,
              stateGasUsed: 0n,
              gasRefund: 0n,
              logs: [],
              returnData: "0x" as const,
              error,
              ...(observe?.length && { steps: [] }),
            });
            // The caller has paid the frame entry charge. Insufficient
            // balance reverts before any new-account gas can be charged.
            const sender = await stateManager.getAccount(address(caller));
            if ((sender?.balance ?? 0n) < value) return failed(0n, "reverted");
            const target = address(to);
            const recipient = await stateManager.getAccount(target);
            if (!recipient || recipient.isEmpty()) {
              const code = await stateManager.getCode(target);
              if (code.length) {
                // RPCStateManager.putCode (including setCode) caches code
                // separately. Ensure the EVM sees this account as alive.
                await stateManager.modifyAccountFields(target, {
                  codeHash: hexToBytes(keccak256(code)),
                });
              } else if ((stateGas ?? 0n) < 120n * HEGOTA_COST_PER_STATE_BYTE) {
                return failed(gas, "out of gas");
              }
            }
          }
          // The steps asked for, of the last run (a schedule may run the
          // call again).
          const watched = observe?.length ? new Set(observe) : undefined;
          let steps: SimStep[] = [];
          let stepCount = 0;
          const onStep = (step: InterpreterStep, done?: () => void) => {
            const index = stepCount++;
            if (watched?.has(step.opcode.code)) {
              const stack = step.stack;
              steps.push({
                index,
                opcode: step.opcode.code,
                address: getAddress(step.address.toString()),
                stack: stack.slice(-2).reverse(),
              });
            }
            done?.();
          };
          // EIP-7708 for this call only: the fork's own transactions keep the
          // forked chain's rules.
          const common = vm.evm.common;
          const eips = common.eips();
          const addLogs = transferLogs && !common.isActivatedEIP(7708);
          if (addLogs) common.setEIPs([...eips, 7708]);
          let result: Awaited<ReturnType<typeof vm.evm.runCall>>;
          let stateGasUsed: bigint | undefined;
          const runCall = () => {
            steps = [];
            stepCount = 0;
            return vm.evm.runCall({
              caller: address(caller),
              to: address(to),
              data: hexToBytes(data),
              value,
              gasLimit: gas,
              gasPrice,
              isStatic,
              skipNonceIncrement: true,
              block: makeBlockContext(),
            });
          };
          // runCall builds its own Message with a zero refund. Seed only
          // the outer call, as nested calls inherit the live counter.
          const prior = schedule === "proof" ? (priorGasRefund ?? 0n) : 0n;
          const seedRefund = (message: Message) => {
            if (message.depth === 0) message.gasRefund = prior;
          };
          if (prior) vm.evm.events!.on("beforeMessage", seedRefund);
          if (watched) vm.evm.events!.on("step", onStep);
          try {
            if (schedule) {
              const run = await withFrameSchedule(
                vm.evm,
                schedule,
                stateGas ?? 0n,
                runCall,
                (r) => !r.execResult.exceptionError,
                (byte) => opcodeSlot.table?.has(byte) ?? false,
              );
              result = run.result;
              stateGasUsed = run.stateGasUsed;
            } else result = await runCall();
          } finally {
            if (addLogs) common.setEIPs(eips);
            if (prior) vm.evm.events!.off("beforeMessage", seedRefund);
            if (watched) vm.evm.events!.off("step", onStep);
          }
          const error = result.execResult.exceptionError;
          // ethrex leaves the target cold. Under the proof schedule the
          // entry point stays cold unless the contract accessed it.
          if (schedule === "proof") {
            if (!error) journal.addWarmedAddress(hexToBytes(to));
          } else {
            if (schedule !== "hegota") journal.addWarmedAddress(hexToBytes(to));
            journal.addWarmedAddress(hexToBytes(caller));
          }
          return {
            ...(stateGasUsed !== undefined && {
              stateGasUsed,
              gasRefund: error
                ? 0n
                : (result.execResult.gasRefund ?? prior) - prior,
            }),
            success: !error,
            returnData: bytesToHex(result.execResult.returnValue) as Hex,
            gasUsed: result.execResult.executionGasUsed,
            logs: (result.execResult.logs ?? []).map(
              ([address, topics, data]) => ({
                address: bytesToHex(address) as Hex,
                topics: topics.map((t) => bytesToHex(t) as Hex),
                data: bytesToHex(data) as Hex,
              }),
            ),
            error: error ? (opcodeSlot.failure ?? error.error) : undefined,
            ...(watched && { steps }),
          };
        }
      },
      checkpoint: () =>
        oneAtATime(stateManager, () => {
          const journal = begin();
          // The first checkpoint is the transaction's start: what changes
          // from here is what stateChanges() reports.
          if (depth === 0) {
            enclosingTrace = stateManager.trace;
            stateManager.trace = { accounts: new Map(), slots: new Map() };
          }
          depth++;
          return journal.checkpoint();
        }),
      async stateChanges() {
        const trace = stateManager.trace ?? {
          accounts: new Map(),
          slots: new Map(),
        };
        const order = (x: bigint, y: bigint) => (x < y ? -1 : x > y ? 1 : 0);
        const byAddress = (a: { address: Hex }, b: { address: Hex }) =>
          order(BigInt(a.address), BigInt(b.address));
        const balances: SimStateChanges["balances"] = [];
        const codes: SimStateChanges["codes"] = [];
        for (const before of trace.accounts.values()) {
          const now = await stateManager.getAccount(before.address);
          const address = getAddress(before.address.toString());
          const balance = now?.balance ?? 0n;
          const code = keccak256(await stateManager.getCode(before.address));
          if (balance !== before.balance)
            balances.push({ address, before: before.balance, after: balance });
          if (code !== before.code)
            codes.push({ address, before: before.code, after: code });
        }
        const slots: SimStateChanges["slots"] = [];
        for (const before of trace.slots.values()) {
          const after = bytesToHex(
            padToBytes32(
              await stateManager.getStorage(before.address, before.key),
            ),
          ) as Hex;
          if (after !== before.before)
            slots.push({
              address: getAddress(before.address.toString()),
              slot: bytesToHex(padToBytes32(before.key)) as Hex,
              before: before.before,
              after,
            });
        }
        balances.sort(byAddress);
        codes.sort(byAddress);
        slots.sort(
          (a, b) => byAddress(a, b) || order(BigInt(a.slot), BigInt(b.slot)),
        );
        return { balances, slots, codes };
      },
      commit: () =>
        oneAtATime(stateManager, async () => {
          await vm.evm.journal.commit();
          closed();
        }),
      revert: () =>
        oneAtATime(stateManager, async () => {
          await vm.evm.journal.revert();
          closed();
        }),
      async getNonce(a) {
        return (await stateManager.getAccount(address(a)))?.nonce ?? 0n;
      },
      async setNonce(a, nonce) {
        await stateManager.modifyAccountFields(address(a), { nonce });
      },
      async getBalance(a) {
        return (await stateManager.getAccount(address(a)))?.balance ?? 0n;
      },
      async setBalance(a, balance) {
        await stateManager.modifyAccountFields(address(a), { balance });
      },
      async getCode(a) {
        return bytesToHex(await stateManager.getCode(address(a))) as Hex;
      },
      isWarm: (a) =>
        journal
          ? journal.isWarmedAddress(hexToBytes(a))
          : pendingWarm.has(a.toLowerCase()),
      warm(a) {
        if (journal) journal.addWarmedAddress(hexToBytes(a));
        else pendingWarm.set(a.toLowerCase(), hexToBytes(a));
      },
      async withOpcodes(opcodes, run) {
        const free = freeOpcodes(common);
        for (const op of opcodes)
          if (!free.has(op.opcode))
            throw new ErrorException(
              `${op.name} (0x${op.opcode.toString(16)}) is an opcode this backend already defines`,
            );
        const previous = opcodeSlot.table;
        opcodeSlot.table = new Map(opcodes.map((op) => [op.opcode, op]));
        try {
          return await run();
        } finally {
          opcodeSlot.table = previous;
        }
      },
    };
  }

  return { transport, handleAction, simContext };
}

async function handleEthCall(
  vm: VM,
  stateManager: RPCStateManager,
  params: any[],
  blockContext: ReturnType<() => { header: any }>,
  defaultGas: bigint,
): Promise<string> {
  const callObj = params[0] ?? {};
  await stateManager.checkpoint();
  try {
    const result = await vm.evm.runCall({
      caller: callObj.from
        ? createAddressFromString(callObj.from)
        : createZeroAddress(),
      to: callObj.to ? createAddressFromString(callObj.to) : undefined,
      data: callObj.data ? hexToBytes(callObj.data) : undefined,
      value: callObj.value ? BigInt(callObj.value) : 0n,
      gasLimit: callObj.gas ? BigInt(callObj.gas) : defaultGas,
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
    return bytesToHex(result.execResult.returnValue);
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
  // A 32-byte word, as eth_getStorageAt answers (the state manager's
  // storage has its leading zeros stripped).
  const value = await stateManager.getStorage(addr, key);
  return bytesToHex(padToBytes32(value));
}
