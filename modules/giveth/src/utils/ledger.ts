import { type NodesInterpreters, unseenBy } from "@evmcrispr/sdk";
import type { Address } from "viem";
import type Giveth from "..";

/** What a pending giveth action changes, per `${chainId}:${account}`:
 *  - `giv`      wallet GIV balance (claim +, stake −, unstake +)
 *  - `staked`   staked GIV (stake +, unstake −)
 *  - `locked`   the lm's totalAmountLocked (lock +, unlock −)
 *  - `unlocked` GIV freed by in-script unlocks (unlock +)
 *  - `claimed`  GIV claimed from the GIVstream (claim +)
 *  - `harvested` staking rewards already collected by a pending claim
 *  - `round:N`  amount already freed by a pending unlock of round N
 */
export type VirtualKind =
  | "giv"
  | "staked"
  | "locked"
  | "unlocked"
  | "claimed"
  | "harvested"
  | `round:${bigint}`;

/* Not to be confused with the sdk's `OffchainOverlay` (`module.offchain`):
 * that records simulated OFF-chain effects inside `sim:fork`, where this
 * ledger is inert (an actionCallback is present). This ledger only bridges
 * on-chain reads across the earlier calls of a batch that is being built. */

/** Pending deltas per module instance. Module instances are recreated on
 *  every `interpret()` run, so keying the WeakMap by instance scopes the
 *  ledger to a single script run without any reset hook. */
const ledgers = new WeakMap<Giveth, Map<object, Map<string, bigint>>>();

function ledgerOf(module: Giveth): Map<object, Map<string, bigint>> {
  let ledger = ledgers.get(module);
  if (!ledger) {
    ledger = new Map();
    ledgers.set(module, ledger);
  }
  return ledger;
}

function bucketKey(kind: VirtualKind, chainId: number, account: Address) {
  return `${kind}:${chainId}:${account.toLowerCase()}`;
}

/**
 * Record what a command's pending actions will change once they execute.
 *
 * Only inside a batch or a block for another chain, whose calls no state has
 * while it is being built.
 * Everywhere else a later read sees them: they were sent, or the read is of
 * the state that the prepared actions leave.
 */
export function recordVirtual(
  module: Giveth,
  interpreters: NodesInterpreters,
  chainId: number,
  account: Address,
  deltas: Partial<Record<VirtualKind, bigint>>,
): void {
  const bucketId = unseenBy(interpreters);
  if (!bucketId) return;
  const ledger = ledgerOf(module);
  let bucket = ledger.get(bucketId);
  if (!bucket) {
    bucket = new Map();
    ledger.set(bucketId, bucket);
  }
  for (const [kind, delta] of Object.entries(deltas)) {
    if (delta === undefined || delta === 0n) continue;
    const key = bucketKey(kind as VirtualKind, chainId, account);
    bucket.set(key, (bucket.get(key) ?? 0n) + delta);
  }
}

/** Sum of the deltas recorded in the batch a command is in. */
export function virtualOf(
  module: Giveth,
  interpreters: Pick<NodesInterpreters, "batchContext" | "carried">,
  chainId: number,
  account: Address,
  kind: VirtualKind,
): bigint {
  const bucketId = unseenBy(interpreters);
  if (!bucketId) return 0n;
  const key = bucketKey(kind, chainId, account);
  return ledgerOf(module).get(bucketId)?.get(key) ?? 0n;
}
