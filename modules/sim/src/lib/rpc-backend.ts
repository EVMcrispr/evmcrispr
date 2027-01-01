import {
  type Action,
  chainLabel,
  chargedFees,
  describeRevertData,
  ErrorException,
  isRpcAction,
  isTransactionAction,
  NATIVE_LOG_ADDRESS,
  RevertError,
  type TransactionAction,
  unpaidFeeError,
} from "@evmcrispr/sdk";
import {
  type Address,
  custom,
  getAddress,
  getContractAddress,
  type Hex,
  hexToBigInt,
  numberToHex,
  pad,
  toEventSelector,
  zeroAddress,
} from "viem";
import {
  type BalanceChange,
  type ForkCall as Call,
  createBatchFetcher,
  estimateForkGas,
  fetchForkBlock,
  rawTransactionAction,
  rpcFetch,
  type SimBackend,
  type SimBackendOpts,
  type SyntheticReceipt,
  snapshotStack,
  syntheticTxHash,
} from "./backend";
import { checkSender, forkHistory, IncludedRevert } from "./history";

/**
 * The `rpc` engine: the chain's own node runs the simulation, through
 * `eth_simulateV1`. Nothing is fetched or executed here. The node keeps no
 * session, so the run's history (its simulated blocks: overrides, then
 * calls) is sent again with every transaction and every read, on top of the
 * pinned block, and grows with the run.
 *
 * - A transaction is the history plus itself; when it succeeds it joins the
 *   history.
 * - The cheats are state overrides (balance, code, storage slots), which a
 *   node applies at the start of a block: one that comes after calls opens a
 *   new block. A time warp or `mine` opens one too, later in time.
 * - A read is the history plus the read. A balance, code or slot has no
 *   call of its own, so one more block places a reader by override: a
 *   contract asking BALANCE or EXTCODECOPY, or the account's own code
 *   swapped for an SLOAD (an override of code keeps the storage).
 */

/** Geth refuses a request with more simulated blocks than this. */
const MAX_BLOCKS = 256;

/** A whole run is one request the node executes: it may take a while. */
const SIMULATE_TIMEOUT_MS = 180_000;

/** Where the readers are placed: an address nothing on a chain uses. */
const READER: Address = "0x00000000000000000000000000000000005e7ea0";

// BALANCE(calldataload(0)), returned as a word.
const BALANCE_READER: Hex = "0x6000353160005260206000f3";
// EXTCODECOPY(calldataload(0), 0, 0, size), returned whole.
const CODE_READER: Hex = "0x600035803b8060006000843c6000f3";
// SLOAD(calldataload(0)) of the account it stands in for, as a word.
const SLOT_READER: Hex = "0x6000355460005260206000f3";
/** Where the code reader goes when a batch reads balances too: one block
 *  places both. */
const CODE_READER_AT: Address = "0x00000000000000000000000000000000005e7ea1";

/** The most reads one request carries. */
const MAX_BATCH = 64;

/** How many times a simulation is asked for before its failure stands. A
 *  node behind a load balancer can fail a request another one answers:
 *  measured 2026-11-12 on dRPC's Gnosis pool, 3 of 40 identical requests
 *  failed with a Nethermind internal error, the rest passed. A simulation
 *  changes nothing, so asking again is safe. */
const SIMULATE_ATTEMPTS = 3;

/** The account `traceTransfers` reports native transfers from, as logs. */
const TRANSFERS: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
/** Where a chain with EIP-7708 live (Sepolia since Amsterdam) logs native
 *  transfers itself: a node reports those instead of `TRANSFERS`. */
const EIP7708_TRANSFERS: Address = getAddress(NATIVE_LOG_ADDRESS);
const TRANSFER_TOPIC = toEventSelector(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
);

interface Override {
  balance?: Hex;
  nonce?: Hex;
  code?: Hex;
  stateDiff?: Record<Hex, Hex>;
}

interface SimBlock {
  number: bigint;
  time: bigint;
  overrides: Record<Address, Override>;
  calls: Call[];
}

type RandaoField = "prevRandao" | "random";
type SimulatedBlock = { calls: CallResult[]; mixHash?: Hex };

interface CallResult {
  status: Hex;
  returnData: Hex;
  gasUsed: Hex;
  logs: { address: Address; topics: Hex[]; data: Hex }[];
  error?: { code: number; message: string; data?: Hex };
}

export async function createRpcBackend(
  opts: SimBackendOpts & { repeatCodeAt?: Address },
): Promise<SimBackend> {
  const { upstreamRpcUrl, chainId, signal } = opts;
  const forkBlock = await fetchForkBlock(
    upstreamRpcUrl,
    opts.blockNumber !== undefined ? BigInt(opts.blockNumber) : "latest",
    signal,
  );
  const baseBlockNumber = forkBlock.number;
  const { baseFee } = forkBlock;
  // The node takes no two blocks of the same time.
  const chain = forkHistory(forkBlock, {
    url: upstreamRpcUrl,
    chainId,
    blockTime: opts.blockTime,
    signal,
    increasing: true,
  });
  const blockTag = numberToHex(baseBlockNumber);

  /** The blocks of `chain`, as they are sent again with each request. None
   *  changes once it is here. */
  const history: SimBlock[] = [];
  /** What the next block starts with: a cheat opens no block, and a read
   *  sees it all the same. */
  let staged: SimBlock["overrides"] = {};
  const stage = (address: Address, override: Override) => {
    const at = getAddress(address);
    staged = {
      ...staged,
      [at]: {
        ...staged[at],
        ...override,
        ...(override.stateDiff && {
          stateDiff: { ...staged[at]?.stateDiff, ...override.stateDiff },
        }),
      },
    };
  };
  /** `extra` on top of what is staged. */
  const onStaged = (extra: SimBlock["overrides"]): SimBlock["overrides"] => {
    const merged = { ...staged };
    for (const [address, override] of Object.entries(extra))
      merged[address as Address] = {
        ...merged[address as Address],
        ...override,
      };
    return merged;
  };

  // Not every node takes a blob base fee among a block's overrides (anvil
  // refuses the field): one that refuses it is not sent it again.
  let blobOverride = true;
  const refusesBlobOverride = (message: string) =>
    blobOverride && /blobBaseFee/.test(message);

  // Every simulated block has the forked block's environment, as the
  // in-process engines give it: its gas limit, PREVRANDAO and blob base
  // fee, and no block producer (COINBASE is zero). Its number and time are
  // later: the node only simulates blocks after the one it is pinned to.
  let randaoField: RandaoField = "prevRandao";
  const encode = (block: SimBlock, field: RandaoField) => ({
    blockOverrides: {
      number: numberToHex(block.number),
      time: numberToHex(block.time),
      gasLimit: numberToHex(forkBlock.gasLimit),
      [field]: forkBlock.prevRandao,
      ...(blobOverride
        ? { blobBaseFee: numberToHex(forkBlock.blobBaseFee) }
        : {}),
      feeRecipient: zeroAddress,
    },
    ...(Object.keys(block.overrides).length > 0
      ? { stateOverrides: block.overrides }
      : {}),
    calls: block.calls,
  });

  /** eth_simulateV1's parameters for `blocks` on the pinned block. */
  function simulateParams(blocks: SimBlock[], field: RandaoField): unknown[] {
    if (blocks.length > MAX_BLOCKS) {
      throw new ErrorException(
        `the rpc engine can send at most ${MAX_BLOCKS} simulated blocks; this run needs ${blocks.length} (each transaction, wait and mined block is one)`,
      );
    }
    // Anvil reinstates a native precompile at each block boundary. Repeat
    // the latest code override, leaving balances and storage to accumulate.
    const address = opts.repeatCodeAt;
    let code: Hex | undefined;
    return [
      {
        blockStateCalls: blocks.map((block) => {
          if (address) {
            const at = block.overrides[address];
            if (at?.code !== undefined) code = at.code;
            else if (code !== undefined)
              block = {
                ...block,
                overrides: { ...block.overrides, [address]: { ...at, code } },
              };
          }
          return encode(block, field);
        }),
        traceTransfers: true,
        validation: false,
      },
      blockTag,
    ];
  }

  // Check that each requested block and call has an answer before
  // interpreting results by position. Some nodes silently ignore
  // prevRandao and accept only random, so also check the reported hash.
  function checkResponse(results: SimulatedBlock[], blocks: SimBlock[]) {
    if (
      !Array.isArray(results) ||
      results.length !== blocks.length ||
      results.some(
        (result, i) =>
          !Array.isArray(result?.calls) ||
          result.calls.length !== blocks[i].calls.length,
      )
    )
      throw new ErrorException(
        "incomplete eth_simulateV1 response from the RPC",
      );
    return {
      wrongRandao: results.some(
        (block) =>
          block.mixHash !== undefined &&
          block.mixHash.toLowerCase() !== forkBlock.prevRandao.toLowerCase(),
      ),
    };
  }

  async function simulate(
    blocks: SimBlock[],
    ignored?: RandaoField,
  ): Promise<SimulatedBlock[]> {
    const field = ignored
      ? ignored === "prevRandao"
        ? "random"
        : "prevRandao"
      : randaoField;
    for (let attempt = 1; ; attempt++) {
      try {
        const result: SimulatedBlock[] = await rpcFetch(
          upstreamRpcUrl,
          "eth_simulateV1",
          simulateParams(blocks, field),
          signal,
          SIMULATE_TIMEOUT_MS,
        );
        if (checkResponse(result, blocks).wrongRandao) {
          if (ignored)
            throw new ErrorException(
              "The RPC did not reproduce the forked block's PREVRANDAO",
            );
          return simulate(blocks, field);
        }
        if (ignored) randaoField = field;
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (refusesBlobOverride(message)) {
          blobOverride = false;
          attempt--;
          continue;
        }
        if (
          /code -32601\)|method not found|does not exist|not supported/i.test(
            message,
          )
        ) {
          throw new ErrorException(
            `the RPC for chain ${chainId} does not offer eth_simulateV1, which the rpc engine runs on: use an RPC that does, or the ethereumjs or revm engine`,
          );
        }
        // A node's refusal, or a pool's 5xx/429, may pass on another node.
        // A timeout already waited the longest a simulation may take, and a
        // cancelled run is over.
        const retryable =
          /upstream RPC rejected|upstream RPC returned HTTP (5\d\d|429)/.test(
            message,
          );
        if (!retryable || signal?.aborted || attempt >= SIMULATE_ATTEMPTS)
          throw err;
      }
    }
  }

  /** The history with `extras` appended as blocks of their own, which are
   *  not kept. The node places them after the last block, so what they read
   *  of their block is one later than the head, and of the time it is now
   *  where that is later. */
  const afterHistory = (
    extras: Omit<SimBlock, "number" | "time">[],
  ): SimBlock[] => {
    // Not the head: a transaction is sent before its block is made.
    const last = history.at(-1);
    let number = last?.number ?? chain.head.number;
    let time = last?.time ?? chain.head.timestamp;
    return [
      ...history,
      ...extras.map(({ overrides, calls }, i) => {
        number++;
        time = time < chain.now ? chain.now : time + 1n;
        return {
          number,
          time,
          calls,
          overrides: i === 0 ? onStaged(overrides) : overrides,
        };
      }),
    ];
  };

  /** Run calls placed in a block of their own after the history. */
  async function readBlock(
    overrides: Record<Address, Override>,
    calls: Call[],
  ): Promise<CallResult[]> {
    const results = await simulate(afterHistory([{ overrides, calls }]));
    return results.at(-1)!.calls;
  }

  // Revert data from the engine's own reader is neither state nor a
  // contract revert. Reject the read so the transport may retry it.
  function readerData(result: CallResult, word: boolean): Hex {
    if (result.status !== "0x1")
      throw new ErrorException("the RPC state reader failed");
    if (word && !/^0x[0-9a-f]{64}$/i.test(result.returnData))
      throw new ErrorException("the RPC state reader did not return a word");
    return result.returnData;
  }

  async function balanceOf(addresses: Address[]): Promise<bigint[]> {
    if (addresses.length === 0) return [];
    const results = await readBlock(
      { [READER]: { code: BALANCE_READER } },
      addresses.map((a) => ({ to: READER, data: pad(a) })),
    );
    return results.map((r) => hexToBigInt(readerData(r, true)));
  }

  /** A failed call as the in-process engines report it: the decoded
   *  reason, else the one the node gives as text only, else `fallback` (its
   *  other words describe its tracer, not the contract). */
  function failure(result: CallResult, fallback: string): RevertError {
    const data = result.error?.data ?? result.returnData;
    const reason = data && data !== "0x" ? describeRevertData(data) : undefined;
    const said = /^execution reverted: (.+)$/s.exec(
      result.error?.message ?? "",
    )?.[1];
    return new RevertError(
      reason ?? said ?? fallback,
      data && data !== "0x" ? data : undefined,
    );
  }

  const toCall = (action: {
    from?: string;
    to?: string;
    data?: string;
    value?: bigint;
    gas?: bigint;
  }): Call => ({
    ...(action.from ? { from: getAddress(action.from) } : {}),
    ...(action.to ? { to: getAddress(action.to) } : {}),
    ...(action.data ? { data: action.data as Hex } : {}),
    ...(action.value ? { value: numberToHex(action.value) } : {}),
    ...(action.gas !== undefined ? { gas: numberToHex(action.gas) } : {}),
  });

  // Native balances at the end of the history, as far as they are known:
  // read once, then followed through every transaction's transfers, so a
  // transaction needs no read before it (a value's top-up) or after it
  // (its balance changes) for an account seen before. A transaction that
  // gives no fee is charged none (validation is off); one that gives fees
  // has its sender's balance set to what it pays (see below), so only
  // transfers, fees and overrides move a balance.
  let known = new Map<Address, bigint>();

  // What each sender's nonce is at the end of the history: the one it had at
  // the pinned block, and one more for each transaction of its since.
  const nonces = new Map<Address, bigint>();
  async function nonceOf(address: Address): Promise<bigint> {
    const at = nonces.get(address);
    if (at !== undefined) return at;
    const base = BigInt(
      await rpcFetch(
        upstreamRpcUrl,
        "eth_getTransactionCount",
        [address, blockTag],
        signal,
      ),
    );
    if (!nonces.has(address)) nonces.set(address, base);
    return nonces.get(address)!;
  }

  // ── reads ──

  async function readCall(call: Call) {
    const results = await readBlock({}, [call]);
    const result = results[0];
    if (result.status !== "0x1") throw failure(result, "execution reverted");
    return result;
  }

  // Every read re-runs the history on the node, and a run asks the same
  // things again (a suggestion's views, a helper's reads): while the
  // history is the same, so is the answer. Anything that changes the
  // history moves `version` on.
  let version = 0;
  const answers = new Map<string, Promise<unknown>>();
  const MEMO = new Set([
    "eth_call",
    "eth_getBalance",
    "eth_getCode",
    "eth_getStorageAt",
  ]);

  const transport = custom({
    async request({ method, params }: { method: string; params?: any[] }) {
      if (!MEMO.has(method)) return read(method, params ?? []);
      const key = `${version}|${method}|${JSON.stringify(params ?? [])}`;
      let answer = answers.get(key);
      if (!answer) {
        answer = enqueue(method, params ?? []);
        answers.set(key, answer);
        // A failed request (a timeout) is not an answer to keep; a revert
        // is, and comes back the same.
        answer.catch((err) => {
          if (!(err instanceof RevertError)) answers.delete(key);
        });
      }
      return answer;
    },
  });

  async function read(method: string, p: any[]): Promise<unknown> {
    switch (method) {
      case "eth_call":
      case "eth_estimateGas": {
        const call = toCall({
          ...p[0],
          value: p[0]?.value ? BigInt(p[0].value) : undefined,
          gas: p[0]?.gas ? BigInt(p[0].gas) : undefined,
        });
        if (method === "eth_call") return (await readCall(call)).returnData;
        return estimateForkGas(
          BigInt(call.gas ?? forkBlock.defaultGas),
          async (gas) => {
            const result = await readCall({ ...call, gas: numberToHex(gas) });
            return hexToBigInt(result.gasUsed);
          },
        );
      }
      case "eth_getBalance": {
        const at = version;
        const [value] = await balanceOf([getAddress(p[0])]);
        learn(p[0], value, at);
        return numberToHex(value);
      }
      case "eth_getCode": {
        const [result] = await readBlock({ [READER]: { code: CODE_READER } }, [
          { to: READER, data: pad(getAddress(p[0])) },
        ]);
        return readerData(result, false);
      }
      case "eth_getStorageAt": {
        const address = getAddress(p[0]);
        const [result] = await readBlock({ [address]: { code: SLOT_READER } }, [
          { to: address, data: pad(p[1] as Hex) },
        ]);
        return readerData(result, true);
      }
      case "eth_blobBaseFee":
        return numberToHex(forkBlock.blobBaseFee);
      case "eth_chainId":
        return numberToHex(chainId);
      case "eth_getTransactionCount":
        return numberToHex(await nonceOf(getAddress(p[0])));
      default:
        return await (chain.read(method, p) ??
          rpcFetch(upstreamRpcUrl, method, p, signal));
    }
  }

  // Reads asked in the same tick (a run's suggestions ask theirs at once)
  // go to the node together, in one JSON-RPC batch. Each eth_call is a
  // simulation of its own, the history and then the call, so no call sees
  // what another wrote: calls in one block share state, and a contract
  // being simulated could write from a "view" to change what a later read
  // returns. Balances, code and slots are read by the engine's own
  // readers, which write nothing, and share one simulation. A simulation
  // the batch did not answer is asked again alone, with its retries.
  const simulationOf = new WeakMap<object, SimBlock[]>();
  const fetchSimulations = createBatchFetcher(upstreamRpcUrl, signal, {
    // Each simulation carries the history: fewer per batch than reads.
    size: 20,
    timeoutMs: SIMULATE_TIMEOUT_MS,
    single: (call) =>
      simulate(simulationOf.get(call)!).catch((error) => ({ failed: error })),
  });
  type Pending = {
    method: string;
    params: any[];
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
  };
  let queue: Pending[] = [];
  let scheduled = false;

  function enqueue(method: string, params: any[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      queue.push({ method, params, resolve, reject });
      if (!scheduled) {
        scheduled = true;
        setTimeout(flush, 0);
      }
    });
  }

  function flush(): void {
    scheduled = false;
    const pending = queue;
    queue = [];
    for (let i = 0; i < pending.length; i += MAX_BATCH)
      void readBatch(pending.slice(i, i + MAX_BATCH));
  }

  const one = (p: Pending) =>
    read(p.method, p.params).then(p.resolve, p.reject);

  /** A balance read of the history's end is a balance known from then. */
  const learn = (address: string, value: bigint, at: number) => {
    if (version === at) known.set(getAddress(address), value);
  };

  async function readBatch(batch: Pending[]): Promise<void> {
    if (batch.length === 1) return one(batch[0]);
    const at = version;
    const calls: { p: Pending; call: Call }[] = [];
    // Balances and code first; storage after, since a slot is read by
    // swapping its account's code.
    const reads: { p: Pending; call: Call }[] = [];
    const slots: { p: Pending; call: Call }[] = [];
    const slotOverrides: Record<Address, Override> = {};
    for (const p of batch) {
      try {
        switch (p.method) {
          case "eth_call":
            calls.push({
              p,
              call: toCall({
                ...p.params[0],
                value: p.params[0]?.value
                  ? BigInt(p.params[0].value)
                  : undefined,
                gas: p.params[0]?.gas ? BigInt(p.params[0].gas) : undefined,
              }),
            });
            break;
          case "eth_getBalance":
            reads.push({
              p,
              call: { to: READER, data: pad(getAddress(p.params[0])) },
            });
            break;
          case "eth_getCode":
            reads.push({
              p,
              call: { to: CODE_READER_AT, data: pad(getAddress(p.params[0])) },
            });
            break;
          case "eth_getStorageAt": {
            const address = getAddress(p.params[0]);
            slotOverrides[address] = { code: SLOT_READER };
            slots.push({
              p,
              call: { to: address, data: pad(p.params[1] as Hex) },
            });
            break;
          }
          default:
            void one(p);
        }
      } catch (error) {
        // Invalid parameters belong to this request alone.
        p.reject(error);
      }
    }

    const answer = ({ p }: { p: Pending }, result: CallResult): void => {
      if (p.method === "eth_call") {
        if (result.status !== "0x1")
          p.reject(failure(result, "execution reverted"));
        else p.resolve(result.returnData);
        return;
      }
      try {
        const data = readerData(result, p.method !== "eth_getCode");
        if (p.method === "eth_getBalance") {
          const value = hexToBigInt(data);
          learn(p.params[0], value, at);
          p.resolve(numberToHex(value));
        } else p.resolve(data);
      } catch (error) {
        p.reject(error);
      }
    };

    // The simulations to ask, each with what it answers. Where the reads
    // sit is fixed now: a cheat while the batch is in flight adds to the
    // history, not to what was sent.
    const simulations: {
      blocks: SimBlock[];
      pending: Pending[];
      finish: (results: { calls: CallResult[] }[]) => void;
    }[] = [];
    if (reads.length > 0 || slots.length > 0) {
      const extras: Omit<SimBlock, "number" | "time">[] = [];
      if (reads.length > 0)
        extras.push({
          overrides: {
            [READER]: { code: BALANCE_READER },
            [CODE_READER_AT]: { code: CODE_READER },
          },
          calls: reads.map((r) => r.call),
        });
      if (slots.length > 0)
        extras.push({
          overrides: slotOverrides,
          calls: slots.map((r) => r.call),
        });
      const blocks = afterHistory(extras);
      const index = blocks.length - extras.length;
      simulations.push({
        blocks,
        pending: [...reads, ...slots].map((r) => r.p),
        finish: (results) => {
          reads.forEach((r, i) => answer(r, results[index].calls[i]));
          slots.forEach((r, i) =>
            answer(r, results[index + (reads.length > 0 ? 1 : 0)].calls[i]),
          );
        },
      });
    }
    for (const c of calls)
      simulations.push({
        blocks: afterHistory([{ overrides: {}, calls: [c.call] }]),
        pending: [c.p],
        finish: (results) => answer(c, results.at(-1)!.calls[0]),
      });

    const requests: { method: string; params: unknown[] }[] = [];
    const asked: typeof simulations = [];
    const field = randaoField;
    for (const sim of simulations) {
      let params: unknown[];
      try {
        params = simulateParams(sim.blocks, field);
      } catch (err) {
        for (const p of sim.pending) p.reject(err);
        continue;
      }
      const request = { method: "eth_simulateV1", params };
      simulationOf.set(request, sim.blocks);
      requests.push(request);
      asked.push(sim);
    }
    let results: any[];
    try {
      results = await fetchSimulations(requests);
    } catch (err) {
      for (const sim of asked) for (const p of sim.pending) p.reject(err);
      return;
    }
    await Promise.all(
      asked.map(async (sim, i) => {
        const result = results[i];
        if (result && typeof result === "object" && "failed" in result) {
          for (const p of sim.pending) p.reject(result.failed);
          return;
        }
        try {
          sim.finish(
            checkResponse(result, sim.blocks).wrongRandao
              ? await simulate(sim.blocks, field)
              : result,
          );
        } catch (err) {
          for (const p of sim.pending) p.reject(err);
        }
      }),
    );
  }

  /** The history changed: no answer read before holds. */
  const changed = () => {
    version++;
    answers.clear();
  };

  // ── writes ──

  async function handleRpcAction(
    method: string,
    params: unknown[],
  ): Promise<void> {
    changed();
    if (method === "evm_increaseTime") {
      chain.advance(BigInt(params[0] as string));
      return;
    }
    if (method.endsWith("_mine") || method === "evm_increaseBlocks") {
      // Keep consecutive waits contiguous. Anvil fills a skipped block
      // with a 12-second step, which rejects shorter waits.
      const count = BigInt((params[0] as string | undefined) ?? "0x1");
      if (count <= 0n) return;
      if (count > MAX_BLOCKS - history.length)
        throw new ErrorException(
          `the rpc engine can send at most ${MAX_BLOCKS} simulated blocks`,
        );
      for (let i = 0n; i < count; i++) {
        chain.mine(1n);
        const { number, timestamp: time } = chain.head;
        history.push({ number, time, overrides: staged, calls: [] });
        staged = {};
      }
      return;
    }
    if (method.endsWith("_setBalance")) {
      const [address, balance] = params as [Address, Hex];
      stage(address, { balance: numberToHex(BigInt(balance)) });
      known.set(getAddress(address), BigInt(balance));
      return;
    }
    if (method.endsWith("_setNonce")) {
      const [address, nonce] = params as [Address, Hex];
      stage(address, { nonce: numberToHex(BigInt(nonce)) });
      nonces.set(getAddress(address), BigInt(nonce));
      return;
    }
    if (method.endsWith("_setCode")) {
      const [address, code] = params as [Address, Hex];
      stage(address, { code });
      return;
    }
    if (method.endsWith("_setStorageAt")) {
      const [address, slot, value] = params as [Address, Hex, Hex];
      stage(address, { stateDiff: { [pad(slot)]: pad(value) } });
      return;
    }
    throw new ErrorException(`Unsupported RPC method in rpc mode: ${method}`);
  }

  let txCounter = 0;

  async function handleTransactionAction(
    action: TransactionAction,
    hash?: Hex,
  ): Promise<SyntheticReceipt> {
    const sender = getAddress(action.from ?? zeroAddress);
    // Checked first, so every engine refuses a fee the same way.
    const fees = chargedFees(action, baseFee);
    const call = toCall({
      from: sender,
      to: action.to,
      data: action.data,
      value: action.value,
      gas: action.gas,
    });
    const [nonce, balance] = await Promise.all([
      nonceOf(sender),
      action.value || fees
        ? (known.get(sender) ??
          balanceOf([sender]).then(([value]) => {
            known.set(sender, value);
            return value;
          }))
        : undefined,
    ]);
    checkSender(chainId, sender, action, { nonce, balance });
    // A transaction that gives fees runs at the price it pays, so GASPRICE
    // reads it. What it pays is settled here, as the in-process engines
    // settle it: its gas used at that price, from the sender, to nobody.
    // The node would first ask for its whole gas limit at that price, so
    // the sender holds that much more while it runs (`cushion`), and its
    // balance and the fee recipient's are set right after it.
    let cushion = 0n;
    let overrides = staged;
    if (fees) {
      call.gasPrice = numberToHex(fees.gasPrice);
      cushion = (action.gas ?? forkBlock.gasLimit) * fees.gasPrice;
      overrides = onStaged({
        [sender]: { balance: numberToHex(balance! + cushion) },
      });
    }
    const { number, timestamp: time } = chain.next();
    const block: SimBlock = { number, time, overrides, calls: [call] };
    // The sender's and recipient's balances after it, read in the same
    // request when not known yet: the accounts a transfer moves most. With
    // fees, the sender's and the fee recipient's are read before it too.
    const ends = [
      ...new Set(
        [call.from, call.to, ...(fees ? [zeroAddress] : [])]
          .filter((a): a is Address => !!a)
          .map((a) => getAddress(a))
          .filter((a) => fees !== undefined || !known.has(a)),
      ),
    ];
    const starts = fees ? [sender, zeroAddress] : [];
    const reader = { [READER]: { code: BALANCE_READER } };
    const results = await simulate([
      ...history,
      ends.length === 0
        ? block
        : {
            ...block,
            overrides: { ...overrides, ...reader },
            calls: [
              ...starts.map((a) => ({ to: READER, data: pad(a) })),
              call,
              ...ends.map((a) => ({ to: READER, data: pad(a) })),
            ],
          },
    ]);
    const lastCalls = results.at(-1)!.calls;
    const at = starts.length;
    const result = lastCalls[at];
    const word = (r: CallResult | undefined) =>
      r?.status === "0x1" && r.returnData.length === 66
        ? hexToBigInt(r.returnData)
        : undefined;
    // A read that did not answer a word is left unknown, to be read alone.
    const endBalances = new Map<Address, bigint>();
    ends.forEach((a, i) => {
      const value = word(lastCalls[at + 1 + i]);
      if (value !== undefined) endBalances.set(a, value);
    });
    // One that fails is in its block all the same: what is left of it is its
    // sender's nonce and the fee.
    const failed =
      result.status === "0x1"
        ? undefined
        : failure(result, "Transaction reverted");
    const emitted = failed ? [] : result.logs;

    // Native transfers, from traceTransfers' logs, else from the chain's own
    // EIP-7708 logs: a node that reported both ways would count each twice.
    const transfersFrom = (emitter: Address) =>
      emitted.filter(
        (l) =>
          getAddress(l.address) === emitter && l.topics[0] === TRANSFER_TOPIC,
      );
    const traced = transfersFrom(TRANSFERS);
    const transfers =
      traced.length > 0 ? traced : transfersFrom(EIP7708_TRANSFERS);
    // Value sent with no transfer reported: this node does not trace them,
    // so balances can no longer be followed from its logs.
    const untraced = !failed && !!action.value && transfers.length === 0;

    const gasUsed = hexToBigInt(result.gasUsed);
    const before = { staged, known: new Map(known) };
    const joins = () => {
      history.push(block);
      nonces.set(sender, nonce + 1n);
      changed();
    };
    let settle: SimBlock["overrides"] = {};
    let feePaid = 0n;
    if (fees) {
      // What the transfers leave the sender and the fee recipient with,
      // from their balances before it, whatever the node charged or paid.
      const net = (address: Address) => {
        let delta = 0n;
        for (const log of transfers) {
          const value = hexToBigInt(log.data);
          if (getAddress(`0x${log.topics[1].slice(-40)}`) === address)
            delta -= value;
          if (getAddress(`0x${log.topics[2].slice(-40)}`) === address)
            delta += value;
        }
        return delta;
      };
      const senderBefore = word(lastCalls[at - 2]);
      const recipientBefore = word(lastCalls[at - 1]);
      if (senderBefore === undefined || recipientBefore === undefined) {
        throw new ErrorException(
          "the rpc engine could not read the balances a transaction's fee is settled from",
        );
      }
      const left = senderBefore - cushion + net(sender);
      feePaid = gasUsed * fees.gasPrice;
      if (left < feePaid) {
        throw unpaidFeeError(chainId, sender, feePaid, left);
      }
      const recipientAfter = recipientBefore + net(zeroAddress);
      settle = {
        [sender]: { balance: numberToHex(left - feePaid) },
        [zeroAddress]: { balance: numberToHex(recipientAfter) },
      };
      endBalances.set(sender, left - feePaid);
      endBalances.set(zeroAddress, recipientAfter);
    }
    if (untraced) known = new Map();
    // traceTransfers' logs are the tracer's; EIP-7708's are the chain's own
    // and stay in the receipt, as a node mines them.
    const logs = emitted
      .filter((l) => getAddress(l.address) !== TRANSFERS)
      // The node's simulation has its own hashes and block numbers.
      // Return the same log shape as the other synthetic backends.
      .map(({ address, topics, data }, logIndex) => ({
        address,
        topics,
        data,
        logIndex,
      }));

    joins();
    staged = settle;
    let changes: BalanceChange[];
    try {
      changes = await balanceChanges(
        transfers,
        endBalances,
        feePaid ? new Map([[sender, -feePaid]]) : undefined,
      );
    } catch (error) {
      // It is in no block until all there is to say of it is known.
      history.pop();
      nonces.set(sender, nonce);
      ({ staged, known } = before);
      changed();
      throw error;
    }
    const [receipt] = chain.include([
      {
        action,
        from: sender,
        nonce,
        gasLimit: action.gas ?? forkBlock.gasLimit,
        receipt: {
          status: failed ? "reverted" : "success",
          transactionHash:
            hash ?? syntheticTxHash(action, chainId, txCounter++),
          contractAddress:
            action.to || failed
              ? undefined
              : getContractAddress({ from: sender, nonce }),
          gasUsed,
          effectiveGasPrice: fees?.gasPrice ?? 0n,
          logs,
          balanceChanges: changes,
        },
      },
    ]);
    if (failed)
      throw new IncludedRevert(failed.message, failed.revertData, receipt);
    return receipt;
  }

  /** Native balance changes, from the transaction's transfer logs and the
   *  balances known or read with it; an account neither is read after it,
   *  and its balance before is that less what it gained. */
  async function balanceChanges(
    transfers: CallResult["logs"],
    read: Map<Address, bigint>,
    fees?: Map<Address, bigint>,
  ): Promise<BalanceChange[]> {
    const net = new Map<Address, bigint>(fees);
    for (const log of transfers) {
      const from = getAddress(`0x${log.topics[1].slice(-40)}`);
      const to = getAddress(`0x${log.topics[2].slice(-40)}`);
      const value = hexToBigInt(log.data);
      net.set(from, (net.get(from) ?? 0n) - value);
      net.set(to, (net.get(to) ?? 0n) + value);
    }
    const moved = [...net].filter(([, delta]) => delta !== 0n);
    const unknown = moved
      .map(([a]) => a)
      .filter((a) => !known.has(a) && !read.has(a));
    // The transaction has joined the history: these are balances after it.
    const after = await balanceOf(unknown);
    unknown.forEach((a, i) => read.set(a, after[i]));
    const changes = moved.map(([address, delta]) => {
      const before = known.get(address);
      return before !== undefined
        ? { address, before, after: before + delta }
        : {
            address,
            before: read.get(address)! - delta,
            after: read.get(address)!,
          };
    });
    for (const [a, value] of read) if (!net.has(a)) known.set(a, value);
    for (const c of changes) known.set(c.address, c.after);
    return changes;
  }

  async function handleAction(
    action: Action,
  ): Promise<SyntheticReceipt | undefined> {
    if (isRpcAction(action)) {
      if (action.method === "eth_sendRawTransaction") {
        const signed = await rawTransactionAction(action.params[0]);
        return handleTransactionAction(signed.action, signed.hash);
      }
      await handleRpcAction(action.method, action.params);
      return undefined;
    }
    if (isTransactionAction(action)) return handleTransactionAction(action);
    return undefined;
  }

  const snapshots = snapshotStack();
  /** The whole state is the history sent with each request, and what is
   *  known of its end. */
  async function snapshot() {
    const blocks = [...history];
    const saved = { staged, txCounter };
    const balances = new Map(known);
    const counts = new Map(nonces);
    const restoreChain = chain.snapshot();
    return snapshots(() => {
      history.splice(0, history.length, ...blocks);
      ({ staged, txCounter } = saved);
      known = balances;
      nonces.clear();
      for (const [address, count] of counts) nonces.set(address, count);
      restoreChain();
      changed();
    });
  }

  return {
    note: chain.slowed
      ? `The blocks of ${chainLabel(chainId)} are less than a second apart. On this fork they are one second apart: its node takes no shorter time.`
      : undefined,
    transport,
    handleAction,
    snapshot,
  };
}
