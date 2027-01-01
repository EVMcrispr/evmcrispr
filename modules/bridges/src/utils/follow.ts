import type { Data, Reading, Stage } from "@evmcrispr/sdk";
import { chainName, type Phrase, phrase, stageTiming } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import type Bridges from "..";
import type { BridgeAdapter, SentTransfer } from "../adapters/types";
import { ambiguousTransfer, onlyTransfer, transferLogs } from "./detect";
import { findSourceReceipt, type SourceTx } from "./receipts";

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
    index,
  }: {
    hash?: Hex;
    /** Steps after the send that are over before the wait. */
    over?: number;
    /** Which one it is of those in its transaction: undefined when that is
     *  not known. */
    index?: (src: SourceTx) => number | undefined;
  } = {},
): Reading<Data[]> {
  return {
    every: transferTiming.every,
    read: (receipt) => {
      const hash = known ?? sentHash(receipt);
      let src: SourceTx | undefined;
      return async (): Promise<Stage<Data[]>> => {
        if (!hash)
          return {
            detail: phrase("Sent. `@bridges:status` says where it stands"),
            end: "stopped",
          };
        src ??= await findSourceReceipt(module, hash, srcChainId);
        const own = index?.(src);
        // An individual send cannot take credit for a group outcome.
        if (
          own === undefined &&
          (known && !index
            ? ambiguousTransfer(adapter, src)
            : transferLogs(adapter, src).length > 1)
        )
          return {
            detail: phrase(
              "Sent. Its transaction holds other transfers too, so it is not followed here",
            ),
            end: "stopped",
          };
        const stage = await adapter.stage(
          module,
          onlyTransfer(adapter, src, own),
          sent,
        );
        // Negative progress tells readStages the node is behind the
        // confirmed claim. Wait for it to catch up.
        return {
          ...stage,
          over: stage.over - over,
          value: stage.end === "done" ? [] : undefined,
        };
      };
    },
  };
}
