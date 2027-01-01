import type { TransactionAction } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { keccak256, parseAbi, toEventSelector } from "viem";

export const L2_MESSENGER = "0x4200000000000000000000000000000000000007";
const messengerAbi = parseAbi([
  "function successfulMessages(bytes32 messageHash) view returns (bool)",
]);

/** For V1 messages the identifier hashes the entire relayMessage calldata.
 * The messenger catches an inner revert so a receipt alone cannot confirm
 * delivery. The same identifier survives a later successful replay. */
export function relayCheck(address: Address, data: Hex) {
  return {
    address,
    eventIdentifier: keccak256(data),
    successTopic: toEventSelector("RelayedMessage(bytes32)"),
    failureTopic: toEventSelector("FailedRelayedMessage(bytes32)"),
    failureEvent: "FailedRelayedMessage",
  } satisfies TransactionAction["receiptCheck"];
}

export function withdrawalCheck(withdrawal: {
  sender: Address;
  target: Address;
  data: Hex;
}) {
  if (withdrawal.sender.toLowerCase() === L2_MESSENGER)
    return relayCheck(withdrawal.target, withdrawal.data);
}

export function messageDelivered(
  client: Pick<PublicClient, "readContract">,
  check: ReturnType<typeof relayCheck>,
) {
  return client.readContract({
    address: check.address,
    abi: messengerAbi,
    functionName: "successfulMessages",
    args: [check.eventIdentifier],
  });
}
