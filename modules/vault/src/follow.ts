import type { Stage } from "@evmcrispr/sdk";
import {
  compactAmount,
  matchingLogs,
  optionalRead,
  outsideText,
  phrase,
  receiptLogs,
  sighting,
} from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { erc20Abi, formatUnits, parseAbi, toEventSelector } from "viem";
import { erc7540Abi } from "./erc7540";

const KINDS = {
  deposit: {
    event: toEventSelector(
      "DepositRequest(address,address,uint256,address,uint256)",
    ),
    pending: "pendingDepositRequest",
    claimable: "claimableDepositRequest",
    /** What a claim gives. */
    gives: "maxMint",
    claim: "vault:claim-deposit",
  },
  redeem: {
    event: toEventSelector(
      "RedeemRequest(address,address,uint256,address,uint256)",
    ),
    pending: "pendingRedeemRequest",
    claimable: "claimableRedeemRequest",
    gives: "maxWithdraw",
    claim: "vault:claim-redeem",
  },
} as const;

/** The id a vault gave the request; most key them by controller, under 0. */
function requestId(receipt: unknown, vault: Address, event: Hex): bigint {
  const log = matchingLogs(receiptLogs(receipt), {
    address: vault,
    topics: [event],
  }).findLast(({ topics }) => topics[3]);
  return log ? BigInt(log.topics[3]) : 0n;
}

/** "9,431.2 shares", "500 USDC": what can be claimed, if the vault says. */
async function claimableText(
  client: PublicClient,
  vault: Address,
  controller: Address,
  kind: keyof typeof KINDS,
): Promise<string | undefined> {
  const read = { address: vault, abi: erc7540Abi } as const;
  const amount = await optionalRead(
    client.readContract({
      ...read,
      functionName: KINDS[kind].gives,
      args: [controller],
    }),
  );
  if (!amount) return undefined;
  const token =
    kind === "deposit"
      ? ((await optionalRead(
          client.readContract({ ...read, functionName: "share" }),
        )) ?? vault)
      : await optionalRead(
          client.readContract({
            address: vault,
            abi: parseAbi(["function asset() view returns (address)"]),
            functionName: "asset",
          }),
        );
  if (!token) return undefined;
  const of = { address: token, abi: erc20Abi } as const;
  const [decimals, symbol] = await Promise.all([
    optionalRead(client.readContract({ ...of, functionName: "decimals" })),
    kind === "deposit"
      ? "shares"
      : optionalRead(client.readContract({ ...of, functionName: "symbol" })),
  ]);
  if (decimals === undefined) return undefined;
  const unit = symbol && outsideText(symbol, 32);
  return `${compactAmount(formatUnits(amount, decimals))} ${unit || "assets"}`;
}

/** Reads where a request of an ERC-7540 vault stands: its one step is the
 *  vault making it claimable, whenever its manager does. */
export function requestReader(
  client: PublicClient,
  vault: Address,
  controller: Address,
  kind: keyof typeof KINDS,
  receipt: unknown,
): () => Promise<Stage> {
  const { event, pending, claimable, claim } = KINDS[kind];
  const args = [requestId(receipt, vault, event), controller] as const;
  const request = sighting();
  return async () => {
    const read = { address: vault, abi: erc7540Abi, args } as const;
    const [waiting, ready] = await Promise.all([
      client.readContract({ ...read, functionName: pending }),
      client.readContract({ ...read, functionName: claimable }),
    ]);
    const requested = {
      over: 0,
      detail: phrase("Requested. Waiting for the vault to process it"),
    };
    if (waiting > 0n) {
      request.seen();
      return requested;
    }
    // What is claimable can be of an earlier request, read from a node that
    // has not seen this one yet.
    if (!request.gone()) return requested;
    if (ready === 0n)
      return {
        detail: phrase("No longer pending: claimed or cancelled"),
        end: "stopped",
      };
    const text = await claimableText(client, vault, controller, kind);
    return {
      over: 1,
      detail: phrase("Claimable$much. Run `$command` next", {
        much: text ? phrase(": $amount", { amount: text }) : "",
        command: claim,
      }),
      end: "done",
    };
  };
}
