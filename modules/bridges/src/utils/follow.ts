import type { Reading, Stage, Words } from "@evmcrispr/sdk";
import { stageTiming, words } from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { toEventSelector } from "viem";
import type Bridges from "..";
import { L2_TO_L1_TX_TOPIC } from "../adapters/lib/arbWithdrawal";
import type { BridgeAdapter, SentTransfer } from "../adapters/types";
import { findSourceReceipt, type SourceTx } from "./receipts";

/** Mutable so tests can shorten it. */
export const transferTiming = { every: stageTiming.every };

const MESSAGE_PASSED_TOPIC = toEventSelector(
  "MessagePassed(uint256,address,address,uint256,uint256,bytes,bytes32)",
);

/** "Bridge 100 USDC Ethereum → Base (CCTP)". */
export function transferTitle(
  verb: "Bridge" | "Claim",
  adapter: BridgeAdapter,
  srcChainId: number,
  dstChainId: number,
  amount?: string,
): Words {
  return words`${verb} ${amount ? words`${amount} ` : ""}${words.chain(srcChainId)} → ${words.chain(dstChainId)} (${adapter.label ?? adapter.name})`;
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

/** Whether the transaction sends more than one transfer of the adapter: a
 *  transfer is found by its transaction, so they cannot be told apart. */
export function holdsSeveral(adapter: BridgeAdapter, src: SourceTx): boolean {
  const topics = new Set(
    [
      ...(adapter.relayHandler?.sourceEvents(src.chainId) ?? []).map(
        (event) => event.topic,
      ),
      MESSAGE_PASSED_TOPIC,
      L2_TO_L1_TX_TOPIC,
    ].map((topic) => topic.toLowerCase()),
  );
  const seen = new Set<string>();
  return src.logs.some((log) => {
    const topic = log.topics?.[0]?.toLowerCase();
    if (!topic || !topics.has(topic)) return false;
    if (seen.has(topic)) return true;
    seen.add(topic);
    return false;
  });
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
            detail: words`Sent. \`@bridges:status\` says where it stands`,
            end: "done",
          };
        src ??= await findSourceReceipt(module, hash, srcChainId);
        if (holdsSeveral(adapter, src))
          return {
            detail: words`Sent. Its transaction holds other transfers too, so it is not followed here`,
            end: "done",
          };
        const stage = await adapter.stage(module, src, sent);
        return { ...stage, over: stage.over - over };
      };
    },
  };
}
