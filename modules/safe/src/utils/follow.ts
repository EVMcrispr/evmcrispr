import type { Reading, Stage } from "@evmcrispr/sdk";
import { explorerLink, matchingLogs, phrase, webLink } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import { keccak256, toHex } from "viem";
import type Safe from "..";
import { safeAbi } from "./reads";
import { getServiceTransaction } from "./txService";

const EXECUTION_SUCCESS = keccak256(toHex("ExecutionSuccess(bytes32,uint256)"));
const EXECUTION_FAILURE = keccak256(toHex("ExecutionFailure(bytes32,uint256)"));

/** Poll interval; mutable so tests can shorten it. */
export const followTiming = { every: 15_000 };

/** Widest block range asked of eth_getLogs at once: under common
 *  public-RPC limits, however long the follower was away. */
const LOG_WINDOW = 2_000n;

interface ExecutionLog {
  topics: readonly (Hex | null)[];
  data: Hex;
  transactionHash: Hex | null;
}

/** The Safe's ExecutionSuccess or ExecutionFailure event for `safeTxHash`
 *  (the hash is indexed on L2 Safes and 1.4.1+, in data before). */
const findExecution = (
  logs: readonly ExecutionLog[],
  safeTxHash: Hex,
): { log: ExecutionLog; success: boolean } | undefined => {
  for (const log of logs) {
    const topic = log.topics[0]?.toLowerCase();
    if (topic !== EXECUTION_SUCCESS && topic !== EXECUTION_FAILURE) continue;
    const hash = log.topics[1] ?? log.data.slice(0, 66);
    if (hash.toLowerCase() === safeTxHash.toLowerCase())
      return { log, success: topic === EXECUTION_SUCCESS };
  }
  return undefined;
};

/** Where a proposed Safe transaction stands, until it executes or its nonce
 *  is used by another one. Confirmation counts come from the service;
 *  execution is proven on-chain by the Safe's ExecutionSuccess (or
 *  ExecutionFailure) event, searched only in the blocks where the Safe's
 *  nonce moved past the proposal's, in bounded windows. "Replaced" is said
 *  when the last window missed and the service does not point at an
 *  execution; as any failure, it counts once two readings agree (an RPC's
 *  log index can trail its state). */
export const proposalReading = (
  module: Safe,
  input: {
    chainId: number;
    safe: Address;
    safeTxHash: Hex;
    nonce: bigint;
    /** The wallet proposed it as a delegate, which confirms nothing. */
    asDelegate?: boolean;
    /** A block at or before the proposal was posted. */
    fromBlock: bigint;
  },
): Reading => ({
  every: followTiming.every,
  read: (_, client) => {
    // The last block at which the proposal's nonce was still unused.
    let unusedAt = input.fromBlock;
    // Once the nonce is used: the latest head block read since it was seen
    // used (the execution is in [unusedAt, usedBy]), and the next block left
    // to search.
    let usedBy: bigint | undefined;
    let searchFrom = input.fromBlock;
    let amount: Stage["amount"];

    const executed = (found: {
      log: ExecutionLog;
      success: boolean;
    }): Stage => {
      const tx = found.log.transactionHash ?? undefined;
      // Like a sent transaction's entry: the full hash, linked on the
      // explorer when the chain has one.
      const link = tx && explorerLink(input.chainId, "tx", tx);
      const where = !tx
        ? phrase("an unknown transaction")
        : link
          ? webLink(link, tx)
          : phrase("$tx", { tx });
      return {
        end: found.success ? "done" : "failed",
        sure: true,
        detail: found.success
          ? phrase("Executed in $where", { where })
          : phrase("Executed but reverted in $where", { where }),
        amount,
        ...(link ? { links: { Transaction: link } } : {}),
        outcome: found.success
          ? { kind: "confirmed", receipt: tx }
          : {
              kind: "reverted",
              reason: `Executed but reverted in ${tx ?? "an unknown transaction"}`,
            },
      };
    };

    /** Asks the service where it saw the proposal execute and checks that
     *  transaction's receipt for the Safe's event. */
    const serviceExecution = async () => {
      const service = await getServiceTransaction(
        module,
        input.chainId,
        input.safeTxHash,
      );
      if (!service.isExecuted || !service.transactionHash) return undefined;
      const receipt = await client.getTransactionReceipt({
        hash: service.transactionHash,
      });
      return findExecution(
        receipt.logs.filter(
          (l) =>
            !("address" in l) ||
            l.address.toLowerCase() === input.safe.toLowerCase(),
        ),
        input.safeTxHash,
      );
    };

    return async (): Promise<Stage> => {
      const block = await client.getBlockNumber({ cacheTime: 0 });
      if (usedBy === undefined) {
        const nonce = await client.readContract({
          address: input.safe,
          abi: safeAbi,
          functionName: "nonce",
          blockNumber: block,
        });
        if (nonce > input.nonce) {
          usedBy = block;
          searchFrom = unusedAt;
        }
      }
      if (usedBy !== undefined) {
        // A node can answer a read pinned to a block with the state of a
        // later one (its head moved in between, or another node of a
        // balancer answered): the execution may then sit after the block
        // the nonce was first seen used at. Each poll searches up to its
        // own head.
        if (block > usedBy) usedBy = block;
        const last = usedBy;
        // Walk the range window by window; every window before the last
        // is searched once. The last is searched again on later polls,
        // as its newest logs may not have been indexed yet.
        for (let from = searchFrom; from <= last; from += LOG_WINDOW) {
          const to =
            from + LOG_WINDOW - 1n < last ? from + LOG_WINDOW - 1n : last;
          const logs = await client.getLogs({
            address: input.safe,
            fromBlock: from,
            toBlock: to,
          });
          // Only the Safe's own events prove its execution, whatever the
          // RPC returned.
          const found = findExecution(
            matchingLogs(logs, { address: input.safe }),
            input.safeTxHash,
          );
          if (found) return executed(found);
          if (to < last) searchFrom = to + 1n;
        }
        const fromService = await serviceExecution().catch(() => undefined);
        if (fromService) return executed(fromService);
        const reason = `Replaced by another transaction at nonce ${input.nonce}`;
        return {
          end: "failed",
          detail: phrase("$reason", { reason }),
          amount,
          outcome: { kind: "replaced", reason },
        };
      }
      unusedAt = block;
      const service = await getServiceTransaction(
        module,
        input.chainId,
        input.safeTxHash,
      );
      const have = service.confirmations.length;
      const need = service.confirmationsRequired;
      amount = [have, need];
      return {
        detail: phrase("$asDelegate$have/$need confirmations, nonce $nonce", {
          asDelegate: input.asDelegate
            ? phrase("Proposed as a delegate. ")
            : "",
          have,
          need,
          nonce: input.nonce,
        }),
        amount,
      };
    };
  },
});
