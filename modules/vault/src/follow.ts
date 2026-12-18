import type { Stage } from "@evmcrispr/sdk";
import {
  compactAmount,
  optionalRead,
  outsideText,
  words,
} from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import {
  erc20Abi,
  formatUnits,
  isAddressEqual,
  parseAbi,
  toEventSelector,
} from "viem";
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
  const logs =
    (receipt as { logs?: { address: Address; topics: Hex[] }[] } | undefined)
      ?.logs ?? [];
  const log = logs.findLast(
    ({ address, topics }) =>
      topics[0] === event && topics[3] && isAddressEqual(address, vault),
  );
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

/** How many readings may miss a request that was just made. */
const UNSEEN = 3;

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
  let unseen = 0;
  let seen = false;
  return async () => {
    const read = { address: vault, abi: erc7540Abi, args } as const;
    const [waiting, ready] = await Promise.all([
      client.readContract({ ...read, functionName: pending }),
      client.readContract({ ...read, functionName: claimable }),
    ]);
    const requested = {
      over: 0,
      detail: words`Requested. Waiting for the vault to process it`,
    };
    if (waiting > 0n) {
      seen = true;
      return requested;
    }
    // What is claimable can be of an earlier request, read from a node that
    // has not seen this one yet.
    unseen += 1;
    if (!seen && unseen < UNSEEN) return requested;
    if (ready === 0n)
      return {
        detail: words`No longer pending: claimed or cancelled`,
        end: "stopped",
      };
    const text = await claimableText(client, vault, controller, kind);
    return {
      over: 1,
      detail: words`Claimable${text ? words`: ${text}` : ""}. Run \`${claim}\` next`,
      end: "done",
    };
  };
}
