import type { Address } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import type Safe from "..";
import type { ApprovedResolver, SafeSignable } from "./signables";
import { fetchQueuedSignable } from "./txService";

/**
 * Where a review finds the item an approveHash on another Safe approves,
 * after the JSON: what this run confirmed, then (unless `service` is false)
 * the other Safe's queue on the Safe Transaction Service. The review trusts
 * an answer only for the hash it hashes to.
 */
export const approvedResolver =
  (module: Safe, { service = true } = {}): ApprovedResolver =>
  async (safe: Address, hash: Hex): Promise<SafeSignable | undefined> => {
    const known = module.approvedItem(safe, hash);
    if (known || !service) return known;
    const chainId = await module.getChainId();
    for (const kind of ["txHash", "messageHash"] as const) {
      try {
        return (
          await fetchQueuedSignable(module, chainId, safe, { kind, hash })
        ).signable;
      } catch {}
    }
    return undefined;
  };
