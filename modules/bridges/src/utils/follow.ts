import type { Reading, Stage } from "@evmcrispr/sdk";
import { chainName, type Phrase, phrase, stageTiming } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import type Bridges from "..";
import type { BridgeAdapter, SentTransfer } from "../adapters/types";
import { transferLogs } from "./detect";
import {
  findSourceReceipt,
  type SourceEvents,
  type SourceTx,
} from "./receipts";

/** Mutable so tests can shorten it. */
export const transferTiming = { every: stageTiming.every };

/** "Bridge 100 USDC Ethereum → Base (CCTP)". */
export function transferTitle(
  verb: "Bridge" | "Claim",
  adapter: BridgeAdapter,
  srcChainId: number,
  dstChainId: number,
  amount?: string,
): Phrase {
  return phrase("$verb $sum$srcChain → $dstChain ($bridge)", {
    verb,
    sum: amount ? phrase("$amount ", { amount }) : "",
    srcChain: chainName(srcChainId),
    dstChain: chainName(dstChainId),
    bridge: adapter.label ?? adapter.name,
  });
}

/** The transaction a confirmed send went out in. */
export function sentHash(receipt: unknown): Hex | undefined {
  const hash =
    typeof receipt === "string"
      ? receipt
      : (receipt as { transactionHash?: unknown } | undefined)?.transactionHash;
  return typeof hash === "string" && /^0x[0-9a-f]{64}$/i.test(hash)
    ? (hash as Hex)
    : undefined;
}

/** Multiple transfers share one lookup key. Only an adapter that can
 *  account for the entire group can resolve them by transaction hash. */
export function ambiguousTransfer(
  adapter: BridgeAdapter,
  src: SourceEvents,
): boolean {
  const transfers = transferLogs(adapter, src);
  return transfers.length > 1 && !adapter.groupsTransfers?.(src, transfers);
}

/** Where a transfer stands until it arrives or needs the user, read by the
 *  transaction that sent it: `hash`, or the one that confirms. */
export function transferReading(
  module: Bridges,
  adapter: BridgeAdapter,
  srcChainId: number,
  sent: SentTransfer,
  {
    hash: known,
    over = 0,
  }: {
    hash?: Hex;
    /** Steps after the send that are over before the wait. */
    over?: number;
  } = {},
): Reading {
  return {
    every: transferTiming.every,
    read: (receipt) => {
      const hash = known ?? sentHash(receipt);
      let src: SourceTx | undefined;
      return async (): Promise<Stage> => {
        if (!hash)
          return {
            detail: phrase("Sent. `@bridges:status` says where it stands"),
            end: "done",
          };
        src ??= await findSourceReceipt(module, hash, srcChainId);
        // An individual send cannot take credit for a group outcome.
        if (
          known
            ? ambiguousTransfer(adapter, src)
            : transferLogs(adapter, src).length > 1
        )
          return {
            detail: phrase(
              "Sent. Its transaction holds other transfers too, so it is not followed here",
            ),
            end: "done",
          };
        const stage = await adapter.stage(module, src, sent);
        // Negative progress tells readStages the node is behind the
        // confirmed claim. Wait for it to catch up.
        return { ...stage, over: stage.over - over };
      };
    },
  };
}
