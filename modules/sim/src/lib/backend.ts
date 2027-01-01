import {
  type Action,
  blobFeeFromHistory,
  ErrorException,
  RevertError,
  type TransactionAction,
} from "@evmcrispr/sdk";
import type { Address, Hex, Transport } from "viem";
import {
  keccak256,
  numberToHex,
  parseTransaction,
  recoverTransactionAddress,
  toHex,
} from "viem";

export interface ForkCall {
  from?: Address;
  to?: Address;
  data?: Hex;
  value?: Hex;
  gas?: Hex;
  gasPrice?: Hex;
}

export interface SimBackendOpts {
  upstreamRpcUrl: string;
  blockNumber?: number;
  chainId: number;
  /** Aborts in-flight upstream RPC fetches when the run is cancelled. */
  signal?: AbortSignal;
}

/**
 * Minimal receipt for a transaction executed by an in-process backend — enough
 * for event captures and the fork's cross-chain relay scanner.
 */
export interface SyntheticReceipt {
  status: "success";
  blockNumber: bigint;
  /** Deterministic pseudo-hash of the simulated transaction. Nothing is
   * broadcast in-process, so this is an opaque identifier for tx captures
   * (`> $var`) — it does not resolve on any RPC. */
  transactionHash: `0x${string}`;
  /** The contract a deployment created. */
  contractAddress?: `0x${string}`;
  /** Gas the transaction used, as far as the backend can tell: what a
   * transaction that gives fees pays for, and what a fee is estimated from. */
  gasUsed?: bigint;
  logs: {
    address: `0x${string}`;
    topics: `0x${string}`[];
    data: `0x${string}`;
    logIndex: number;
  }[];
  /** Every account whose balance of the chain's own currency the
   *  transaction changed, read from the backend's state changes: value
   *  sent by any call at any depth, a selfdestruct, a fee. */
  balanceChanges?: BalanceChange[];
}

/** One account's native balance before and after a transaction. */
export interface BalanceChange {
  address: `0x${string}`;
  before: bigint;
  after: bigint;
}

/**
 * Contract for in-process simulation backends (ethereumjs, revm): a viem
 * transport for the read path and an action handler for the write path.
 */
export interface SimBackend {
  transport: Transport;
  handleAction(action: Action): Promise<SyntheticReceipt | undefined>;
  /**
   * Records the whole simulated state (accounts, clock, blocks, rules) and
   * returns what puts it back. Taken between transactions. They nest:
   * restoring one discards those taken after it, and restoring one that is
   * gone does nothing, so it can run in a `finally`, also after a call that
   * failed or was cancelled.
   */
  snapshot(): Promise<() => Promise<void>>;
}

/** The order of a backend's open snapshots: `restore` runs at most once,
 *  and not at all once an earlier snapshot was restored. */
export function snapshotStack() {
  const open: symbol[] = [];
  return (restore: () => Promise<void> | void): (() => Promise<void>) => {
    const id = Symbol();
    open.push(id);
    return async () => {
      const at = open.indexOf(id);
      if (at < 0) return;
      open.length = at;
      await restore();
    };
  };
}

/** A stalled upstream (rate limiter that never responds, dead connection)
 *  would otherwise hang the simulation forever. */
export const RPC_TIMEOUT_MS = 30_000;

/**
 * JSON-RPC fetch that surfaces `error` responses — @ethereumjs/util's
 * fetchFromProvider returns `json.result` without checking `json.error`,
 * turning upstream RPC failures into cryptic undefined-dereference
 * TypeErrors deep inside the VM.
 */
export async function rpcFetch(
  url: string,
  method: string,
  params: unknown[],
  signal?: AbortSignal,
  /** Longer for a request the node itself spends long on (a whole
   *  simulation), not for a hung upstream. */
  timeoutMs: number = RPC_TIMEOUT_MS,
): Promise<any> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
  } catch (err) {
    if (signal?.aborted) {
      throw new ErrorException("Execution cancelled");
    }
    if (timeout.aborted) {
      throw new ErrorException(
        `upstream RPC timed out after ${timeoutMs / 1000}s for ${method}`,
      );
    }
    throw err;
  }
  if (!res.ok) {
    throw new ErrorException(
      `upstream RPC returned HTTP ${res.status} for ${method}`,
    );
  }
  const json = await res.json();
  if (json?.id !== 1 || "result" in json === "error" in json)
    throw new ErrorException(`invalid upstream RPC response for ${method}`);
  if (json.error) {
    throw new ErrorException(
      `upstream RPC rejected ${method}: ${json.error.message} (code ${json.error.code})`,
    );
  }
  return json.result;
}

/** One JSON-RPC request of a batch. */
export interface RpcCall {
  method: string;
  params: unknown[];
}

/**
 * Asks many reads in JSON-RPC batches: a provider answers a batch of a
 * hundred reads in about the time of one (dRPC, measured 2026-11-12).
 * Providers limit batches their own way (10 items on OP's public RPC, a
 * size or rate limit elsewhere), so a batch that is refused is split and
 * the size remembered for the next; at one item it is a plain request.
 * An item the batch answered with an error is asked again alone, which
 * reports it as `rpcFetch` does. Results come back in the calls' order.
 */
export function createBatchFetcher(
  url: string,
  signal?: AbortSignal,
  options: {
    size?: number;
    concurrency?: number;
    /** How long a batch may take: longer for work the node itself does. */
    timeoutMs?: number;
    /** How one call is asked on its own (`rpcFetch` by default). */
    single?: (call: RpcCall) => Promise<any>;
  } = {},
): (calls: readonly RpcCall[]) => Promise<any[]> {
  let size = options.size ?? 100;
  const concurrency = options.concurrency ?? 4;
  const single =
    options.single ??
    ((c: RpcCall) => rpcFetch(url, c.method, c.params, signal));

  async function asBatch(calls: readonly RpcCall[]): Promise<any[]> {
    if (calls.length === 1 || size === 1) return Promise.all(calls.map(single));
    const timeout = AbortSignal.timeout(options.timeoutMs ?? RPC_TIMEOUT_MS);
    let answers: unknown;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          calls.map((c, i) => ({
            jsonrpc: "2.0",
            id: i,
            method: c.method,
            params: c.params,
          })),
        ),
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      answers = res.ok ? await res.json() : undefined;
    } catch (err) {
      if (signal?.aborted) throw new ErrorException("Execution cancelled");
      if (!timeout.aborted) throw err;
      answers = undefined;
    }
    if (!Array.isArray(answers)) {
      // Refused whole (too large, rate limited, no batches): smaller.
      size = Math.max(1, Math.floor(calls.length / 2));
      return run(calls);
    }
    const byId = new Map<number, any>();
    for (const answer of answers) {
      // Repeated ids are ambiguous. Retry that read alone, even if one
      // of the conflicting replies looks valid.
      const id = answer?.id;
      byId.set(id, byId.has(id) ? undefined : answer);
    }
    return Promise.all(
      calls.map((c, i) => {
        const a = byId.get(i);
        return a && !("error" in a) && "result" in a ? a.result : single(c);
      }),
    );
  }

  async function run(calls: readonly RpcCall[]): Promise<any[]> {
    const chunks: RpcCall[][] = [];
    for (let i = 0; i < calls.length; i += size)
      chunks.push(calls.slice(i, i + size));
    const results: any[][] = new Array(chunks.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, chunks.length) }, async () => {
        while (next < chunks.length) {
          const i = next++;
          results[i] = await asBatch(chunks[i]);
        }
      }),
    );
    return results.flat();
  }

  return (calls) => (calls.length === 0 ? Promise.resolve([]) : run(calls));
}

export function padToBytes32(input: Uint8Array): Uint8Array {
  if (input.length === 32) return input;
  const padded = new Uint8Array(32);
  padded.set(input, 32 - input.length);
  return padded;
}

/** An upstream that is itself a fork node (anvil mid-reset, a lagging
 *  load-balanced RPC) can report a head it cannot serve yet; give it a
 *  few seconds before treating the block as missing. */
const BLOCK_FETCH_ATTEMPTS = 5;
const BLOCK_FETCH_RETRY_MS = 1_500;

/** The rules an in-process engine runs a fork with: the forked chain's at
 *  the forked block, as far as `forkRules` can tell them apart. */
export type ForkRules = "prague" | "osaka" | "amsterdam";

/** EIP-7825: the most gas one transaction may have from Osaka. From
 *  Amsterdam it caps only the regular gas (EIP-8037), not the transaction. */
export const TX_GAS_LIMIT_CAP = 1n << 24n;

/** The gas a transaction that gives none runs with before Osaka. */
const PRE_OSAKA_DEFAULT_GAS = 30_000_000n;

/** What a fork's block environment takes from the forked block. */
export interface ForkBlock {
  header: Record<string, unknown>;
  number: bigint;
  timestamp: bigint;
  /** 0 before London: what a transaction that gives fees pays at least. */
  baseFee: bigint;
  /** GASLIMIT. Transactions are not capped by it in a fork. */
  gasLimit: bigint;
  /** PREVRANDAO: the block's mixHash (zero before the merge). */
  prevRandao: `0x${string}`;
  /** BLOBBASEFEE, as the chain prices it (its own blob schedule), and the
   *  excess blob gas it comes from; 1 and 0 on a chain without blobs. */
  blobBaseFee: bigint;
  excessBlobGas: bigint;
  /** SLOTNUM (EIP-7843): the block's slot, however far the fork's clock
   *  moves; 0 for a block from before Amsterdam, whose header has none. */
  slotNumber: bigint;
  /** The chain's rules at the block (`forkRules`). */
  rules: ForkRules;
  /** The gas a transaction that gives none runs with: what the chain would
   *  let it have under those rules. */
  defaultGas: bigint;
}

/** Block reads share the clock the engine uses. Above the pin the node's
 * blocks belong to a different history, even when their heights match. */
export function forkBlocks(base: ForkBlock, url: string, signal?: AbortSignal) {
  let mined = new Map<bigint, bigint>();
  const upstream = (params: unknown[]) =>
    rpcFetch(url, "eth_getBlockByNumber", params, signal);
  return {
    remember(number: bigint, timestamp: bigint) {
      mined.set(number, timestamp);
    },
    /** Returns what forgets the blocks remembered from now on. */
    snapshot() {
      const saved = new Map(mined);
      return () => {
        mined = saved;
      };
    },
    async read(params: unknown[], head: bigint, now: bigint) {
      const [tag, full] = params;
      if (tag === "safe" || tag === "finalized") {
        const block = await upstream(params);
        return block && BigInt(block.number) <= base.number ? block : null;
      }
      const number =
        tag === "latest" || tag === "pending"
          ? head
          : tag === "earliest"
            ? 0n
            : BigInt(String(tag));
      if (number < base.number) return upstream(params);
      const timestamp = number === head ? now : mined.get(number);
      if (
        number === base.number &&
        (timestamp ?? base.timestamp) === base.timestamp
      )
        return full
          ? upstream([numberToHex(number), true])
          : structuredClone(base.header);
      if (timestamp === undefined || number > head) return null;
      // Only environment fields are known. A simulated block has no
      // canonical hash, roots or list of mined transaction hashes.
      const {
        miner,
        mixHash,
        gasLimit,
        baseFeePerGas,
        excessBlobGas,
        slotNumber,
      } = base.header;
      return {
        number: numberToHex(number),
        timestamp: numberToHex(timestamp),
        miner,
        mixHash,
        gasLimit,
        baseFeePerGas,
        excessBlobGas,
        slotNumber,
        hash: null,
        transactions: [],
      };
    },
  };
}

/** Init code that runs CLZ (EIP-7939, Osaka) on 1 and returns the result,
 *  255; an older chain stops at the unknown opcode. */
const CLZ_PROBE = "0x60011e60005260206000f3";

/**
 * The rules the chain runs at a block. An Amsterdam header carries the
 * hash of the block's access list and its slot number (EIP-7928, EIP-7843),
 * which no earlier header has. Osaka adds nothing to the header, so a call
 * at the block tells it apart: `clz` is what `CLZ_PROBE` answered. A chain
 * the probe cannot read runs Prague's rules, as every fork did before.
 */
function forkRules(
  block: { blockAccessListHash?: unknown; slotNumber?: unknown },
  clz: unknown,
): ForkRules {
  if (block.blockAccessListHash != null || block.slotNumber != null)
    return "amsterdam";
  return typeof clz === "string" && BigInt(clz) === 255n ? "osaka" : "prague";
}

/** The gas a transaction that gives none runs with under a chain's rules:
 *  at most the transaction cap from Osaka, the block's own gas limit from
 *  Amsterdam (which lifts that cap for the transaction as a whole). */
export function defaultGasFor(rules: ForkRules, blockGasLimit: bigint): bigint {
  if (rules === "amsterdam") return blockGasLimit;
  if (rules === "osaka") return TX_GAS_LIMIT_CAP;
  return PRE_OSAKA_DEFAULT_GAS;
}

/** Estimate on the same state as eth_call. The charged gas can be too
 * little to run the call (refunds and gas withheld from subcalls). Try
 * that amount first, increasing it only on an execution failure.
 * Every limit returned has actually run the call on this fork. */
export async function estimateForkGas(
  limit: bigint,
  run: (gas: bigint) => Promise<bigint>,
): Promise<Hex> {
  const used = await run(limit);
  if (used <= 0n || used > limit)
    throw new ErrorException("Invalid gas usage returned by the fork");
  let gas = used;
  while (gas < limit) {
    try {
      await run(gas);
      return numberToHex(gas);
    } catch (error) {
      if (!(error instanceof RevertError)) throw error;
      gas = gas === used ? used + used / 63n + 2300n : gas * 2n;
    }
  }
  return numberToHex(limit);
}

/** Refuses a transaction that asks for more gas than the rules let one have,
 *  as a node does before running it (EIP-7825). Calls are not held to it. */
export function checkTxGas(rules: ForkRules, gas: bigint | undefined): void {
  if (rules === "osaka" && gas !== undefined && gas > TX_GAS_LIMIT_CAP)
    throw new ErrorException(
      `The gas limit (${gas}) is too high: the chain gives a transaction at most ${TX_GAS_LIMIT_CAP} (EIP-7825)`,
    );
}

/** One entry of the node's fork schedule (`eth_config`, EIP-7910). */
interface ForkConfig {
  activationTime?: number | string;
  systemContracts?: Record<string, unknown>;
}

/**
 * When the chain activates Amsterdam, as its node has it scheduled. A
 * config names no fork, but Amsterdam's is the first with the builder
 * deposit contract (EIP-8282). Osaka is not looked for: its mark, the
 * P256 precompile, is one that many L2s had before it. Undefined when
 * nothing is scheduled, or when the node does not say.
 */
async function amsterdamTime(
  rpcUrl: string,
  signal?: AbortSignal,
): Promise<bigint | undefined> {
  try {
    const { current, next, last } = (await rpcFetch(
      rpcUrl,
      "eth_config",
      [],
      signal,
    )) as Record<"current" | "next" | "last", ForkConfig | null>;
    // In the order they activate: the first that has it is the fork.
    const config = [current, next, last].find(
      (c) => c?.systemContracts?.BUILDER_DEPOSIT_CONTRACT_ADDRESS,
    );
    return config?.activationTime === undefined
      ? undefined
      : BigInt(config.activationTime);
  } catch {
    return undefined;
  }
}

/**
 * The rules of a fork whose clock moves: the forked block's, until its time
 * reaches Amsterdam's activation. The schedule is asked for once, when the
 * clock first moves, so a run that never waits asks nothing.
 */
export function rulesOverTime(
  rpcUrl: string,
  block: Pick<ForkBlock, "rules" | "defaultGas" | "gasLimit">,
  signal?: AbortSignal,
): (timestamp: bigint) => Promise<{ rules: ForkRules; defaultGas: bigint }> {
  let activation: Promise<bigint | undefined> | undefined;
  return async (timestamp) => {
    if (block.rules !== "amsterdam") {
      activation ??= amsterdamTime(rpcUrl, signal);
      const at = await activation;
      if (at !== undefined && timestamp >= at)
        return {
          rules: "amsterdam",
          defaultGas: defaultGasFor("amsterdam", block.gasLimit),
        };
    }
    return { rules: block.rules, defaultGas: block.defaultGas };
  };
}

const ZERO_WORD = `0x${"00".repeat(32)}` as const;

/** The forked block's environment: its number, timestamp, base fee, gas limit,
 *  mixHash, blob base fee and slot. All is asked at once, also for the latest
 *  block, whose number is not known then. */
export async function fetchForkBlock(
  rpcUrl: string,
  at: bigint | "latest",
  signal?: AbortSignal,
): Promise<ForkBlock> {
  /** The chain's own price for the block's blobs (a chain's schedule can
   *  differ from mainnet's), and what tells its rules. */
  const around = (tag: string) =>
    Promise.all([
      rpcFetch(rpcUrl, "eth_feeHistory", ["0x1", tag, []], signal).catch(
        () => undefined,
      ),
      rpcFetch(rpcUrl, "eth_call", [{ data: CLZ_PROBE }, tag], signal).catch(
        () => undefined,
      ),
    ]);
  const asked = at === "latest" ? at : numberToHex(at);
  for (let attempt = 1; ; attempt++) {
    const [block, first] = await Promise.all([
      rpcFetch(rpcUrl, "eth_getBlockByNumber", [asked, false], signal),
      around(asked),
    ]);
    if (block != null) {
      const number = BigInt(block.number);
      if (at !== "latest" && number !== at)
        throw new ErrorException(
          `Upstream RPC returned block ${number} instead of ${at}`,
        );
      // A block may have been added between the answers: then what goes with
      // this one is asked by its number.
      const same =
        at !== "latest" ||
        (first[0]?.oldestBlock && BigInt(first[0].oldestBlock) === number);
      const [history, clz] = same ? first : await around(numberToHex(number));
      const rules = forkRules(block, clz);
      const blobFee = blobFeeFromHistory(history, number);
      const gasLimit = BigInt(block.gasLimit ?? 30_000_000);
      return {
        header: block,
        number,
        timestamp: BigInt(block.timestamp),
        baseFee: block.baseFeePerGas ? BigInt(block.baseFeePerGas) : 0n,
        gasLimit,
        prevRandao: (block.mixHash as `0x${string}` | undefined) ?? ZERO_WORD,
        blobBaseFee: blobFee ?? 1n,
        excessBlobGas: block.excessBlobGas ? BigInt(block.excessBlobGas) : 0n,
        slotNumber: BigInt(block.slotNumber ?? 0),
        rules,
        defaultGas: defaultGasFor(rules, gasLimit),
      };
    }
    if (attempt >= BLOCK_FETCH_ATTEMPTS) {
      throw new ErrorException(
        `Block ${at} not found on upstream RPC (${rpcUrl}). ` +
          `The RPC may not serve this block or may be rate-limiting requests.`,
      );
    }
    await new Promise((r) => setTimeout(r, BLOCK_FETCH_RETRY_MS));
    if (signal?.aborted) throw new ErrorException("Execution cancelled");
  }
}

/**
 * Pseudo transaction hash for an in-process execution: keccak of the
 * chain id, action fields and per-chain counter, so identical actions in
 * one simulation still get distinct hashes.
 */
export function syntheticTxHash(
  action: Action,
  chainId: number,
  counter: number,
): `0x${string}` {
  const a = action as {
    from?: string;
    to?: string;
    data?: string;
    value?: bigint;
  };
  return keccak256(
    toHex(
      JSON.stringify({
        chainId,
        from: a.from,
        to: a.to,
        data: a.data,
        value: a.value !== undefined ? String(a.value) : undefined,
        counter,
      }),
    ),
  );
}

/**
 * A signed transaction an `eth_sendRawTransaction` action carries, as the
 * transaction its signer sends: an in-process backend runs it impersonated,
 * at the nonce it was signed with. Its fees are not charged.
 */
export async function rawTransactionAction(
  raw: unknown,
): Promise<TransactionAction> {
  if (typeof raw !== "string" || !/^0x[0-9a-fA-F]*$/.test(raw))
    throw new ErrorException("eth_sendRawTransaction takes signed bytes");
  const tx = parseTransaction(raw as Hex);
  const from = await recoverTransactionAddress({
    serializedTransaction: raw as never,
  });
  return {
    from,
    to: tx.to ?? undefined,
    data: tx.data ?? "0x",
    value: tx.value,
    gas: tx.gas,
    nonce: tx.nonce ?? 0,
  } as TransactionAction;
}
