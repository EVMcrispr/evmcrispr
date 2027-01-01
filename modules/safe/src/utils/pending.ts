import type { BatchContext, NodesInterpreters } from "@evmcrispr/sdk";
import { ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { isAddressEqual } from "viem";
import type Safe from "..";
import type { SafeState } from "./assess";
import { getOwners, getThreshold } from "./reads";

/**
 * What the Safe commands of a run have collected and not yet sent, per Safe.
 *
 * A batch is built before any of it runs, and a run without an executor
 * sends nothing at all: the chain still answers the state a Safe had before
 * the actions already collected. Reading it again for the next command
 * would build that command on a nonce, owners and a threshold the earlier
 * ones have moved. The ledger carries them forward instead (as giveth's
 * does for its balances): each execution is reviewed against what the
 * previous ones leave.
 */
export interface PendingSafe {
  /** Executions collected so far: each one consumes a nonce. */
  executions: bigint;
  /** What they leave the Safe with, when they change it. */
  state?: SafeState;
  /** Why that can no longer be told (a call that cannot be followed). */
  unknown?: string;
  /** Hashes approved on-chain by actions collected so far. */
  approvals: Set<string>;
}

/** Bucket of what is recorded outside any batch, in a run with no executor. */
const GLOBAL: object = {};

/** Per module instance: instances are recreated on every `interpret()` run,
 *  which scopes the ledger to one run without a reset hook. */
const ledgers = new WeakMap<Safe, Map<object, Map<string, PendingSafe>>>();

/** A block inside a batch runs in the same transaction, so it records with
 *  the batch around it. */
const outerOf = new WeakMap<BatchContext, BatchContext>();

export const joinBatch = (
  outer: BatchContext | undefined,
  inner: BatchContext,
): void => {
  if (outer) outerOf.set(inner, outer);
};

const rootOf = (context: BatchContext): BatchContext => {
  let root = context;
  for (let outer = outerOf.get(root); outer; outer = outerOf.get(root))
    root = outer;
  return root;
};

const keyOf = (chainId: number, safe: Address) =>
  `${chainId}:${safe.toLowerCase()}`;

const approvalKey = (owner: Address, hash: string) =>
  `${owner.toLowerCase()}:${hash.toLowerCase()}`;

/** Where a command records: its batch, or the run when nothing sends its
 *  actions. With an executor outside a batch they are sent as soon as the
 *  command returns, and the chain is right again. */
const recordingBucket = (
  module: Safe,
  interpreters: NodesInterpreters,
): Map<string, PendingSafe> | undefined => {
  const id = interpreters.batchContext
    ? rootOf(interpreters.batchContext)
    : interpreters.actionCallback
      ? undefined
      : GLOBAL;
  if (!id) return;
  let ledger = ledgers.get(module);
  if (!ledger) {
    ledger = new Map();
    ledgers.set(module, ledger);
  }
  let bucket = ledger.get(id);
  if (!bucket) {
    bucket = new Map();
    ledger.set(id, bucket);
  }
  return bucket;
};

const entryOf = (
  bucket: Map<string, PendingSafe>,
  chainId: number,
  safe: Address,
): PendingSafe => {
  const key = keyOf(chainId, safe);
  let entry = bucket.get(key);
  if (!entry) {
    entry = { executions: 0n, approvals: new Set() };
    bucket.set(key, entry);
  }
  return entry;
};

/** What is pending for `safe` as seen from a command: what the run recorded
 *  outside batches, then what its own batch did. */
export const pendingOf = (
  module: Safe,
  interpreters: NodesInterpreters,
  chainId: number,
  safe: Address,
): PendingSafe => {
  const ledger = ledgers.get(module);
  const key = keyOf(chainId, safe);
  const run = ledger?.get(GLOBAL)?.get(key);
  const batch = interpreters.batchContext
    ? ledger?.get(rootOf(interpreters.batchContext))?.get(key)
    : undefined;
  return {
    executions: (run?.executions ?? 0n) + (batch?.executions ?? 0n),
    // The batch built on what the run had recorded: its state is the later.
    state: batch?.state ?? run?.state,
    unknown: batch?.unknown ?? run?.unknown,
    approvals: new Set([
      ...(run?.approvals ?? []),
      ...(batch?.approvals ?? []),
    ]),
  };
};

export const isApproved = (
  pending: PendingSafe | undefined,
  owner: Address,
  hash: string,
): boolean => !!pending?.approvals.has(approvalKey(owner, hash));

/** Record an execution of `safe`: it consumes a nonce and leaves the Safe
 *  as `after` (`undefined` when it changes none of what is tracked). */
export const recordExecution = (
  module: Safe,
  interpreters: NodesInterpreters,
  chainId: number,
  safe: Address,
  after?: { state: SafeState } | { unknown: string },
): void => {
  const bucket = recordingBucket(module, interpreters);
  if (!bucket) return;
  const entry = entryOf(bucket, chainId, safe);
  entry.executions += 1n;
  if (after && "unknown" in after) entry.unknown = after.unknown;
  else if (after) entry.state = after.state;
};

/** Record that `owner` approves `hash` on-chain for `safe`. */
export const recordApproval = (
  module: Safe,
  interpreters: NodesInterpreters,
  chainId: number,
  safe: Address,
  owner: Address,
  hash: string,
): void => {
  const bucket = recordingBucket(module, interpreters);
  if (!bucket) return;
  entryOf(bucket, chainId, safe).approvals.add(approvalKey(owner, hash));
};

/**
 * What is pending for the `safe` a read helper is asked about, after the
 * checks a read at build time owes. The helper answers from it where it
 * holds the value, and from the chain otherwise.
 *
 * A batch that has collected actions has moved on from what the chain
 * answers. Where the Safe commands recorded what they did to this Safe, the
 * read follows them; where nothing was recorded the actions are someone
 * else's and cannot be followed, and inside the Safe's own block its
 * earlier lines are not recorded yet: both are refused, as any build-time
 * read after actions is.
 */
export const pendingForRead = async (
  module: Safe,
  interpreters: NodesInterpreters,
  helper: string,
  safe: Address,
): Promise<PendingSafe> => {
  const pending = pendingOf(
    module,
    interpreters,
    await module.getChainId(),
    safe,
  );
  const refusal = pendingRefusal(pending, safe);
  if (refusal) throw new ErrorException(refusal);
  const batch = interpreters.batchContext;
  const recorded = pending.executions > 0n || pending.state !== undefined;
  const ownBlock =
    !!module.currentSafe && isAddressEqual(module.currentSafe, safe);
  if (batch?.hasActions && (!recorded || ownBlock))
    throw new ErrorException(
      `helper @${helper} reads on-chain state at batch-build time and cannot observe the effects of earlier actions in the same ${batch.name}; read it into a variable with \`set\` at the beginning of the ${batch.name} and use the variable instead`,
    );
  return pending;
};

/** The owners of `safe`, in the order the Safe lists them, once what is
 *  pending for it has run. */
export const ownersAfterPending = async (
  module: Safe,
  interpreters: NodesInterpreters,
  safe: Address,
): Promise<Address[]> =>
  pendingOf(module, interpreters, await module.getChainId(), safe).state
    ?.owners ?? getOwners(await module.getClient(), safe);

/** The threshold of `safe` once what is pending for it has run. */
export const thresholdAfterPending = async (
  module: Safe,
  interpreters: NodesInterpreters,
  safe: Address,
): Promise<bigint> =>
  pendingOf(module, interpreters, await module.getChainId(), safe).state
    ?.threshold ?? getThreshold(await module.getClient(), safe);

/** Refuse to build on a Safe whose pending state cannot be told. */
export const pendingRefusal = (
  pending: PendingSafe,
  safe: Address,
): string | undefined =>
  pending.unknown &&
  `an earlier transaction of Safe ${safe} collected here ${pending.unknown}, so what it leaves the Safe with (owners, threshold, guards) cannot be told before it runs: send it first, and build this one once it has run`;
