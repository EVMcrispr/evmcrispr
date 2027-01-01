import type { Module } from "@evmcrispr/sdk";
import { clientFor, matchingLogs } from "@evmcrispr/sdk";
import type { Address, Hex, Log } from "viem";
import {
  decodeAbiParameters,
  hexToBigInt,
  hexToNumber,
  size,
  slice,
  toEventSelector,
} from "viem";
import { mainnet } from "viem/chains";
import { getL2TransactionHashes } from "viem/op-stack";
import { OP_ROUTES } from "../../addresses";
import { destinationReceipt } from "../../utils/receipts";
import { L2_MESSENGER, messageDelivered, relayCheck } from "./opMessenger";

/**
 * Codec for the OptimismPortal's `TransactionDeposited` opaqueData blob:
 *   mint u256 | value u256 | gasLimit u64 | isCreation u8 | data...
 * (see OptimismPortal.depositTransaction / Types.UserDepositTransaction)
 */
export interface OpDeposit {
  mint: bigint;
  value: bigint;
  gasLimit: bigint;
  isCreation: boolean;
  data: Hex;
}

export function decodeOpaqueData(opaqueData: Hex): OpDeposit {
  return {
    mint: hexToBigInt(slice(opaqueData, 0, 32)),
    value: hexToBigInt(slice(opaqueData, 32, 64)),
    gasLimit: hexToBigInt(slice(opaqueData, 64, 72)),
    isCreation: hexToNumber(slice(opaqueData, 72, 73)) === 1,
    data: size(opaqueData) > 73 ? slice(opaqueData, 73) : "0x",
  };
}

/** Right 20 bytes of a bytes32-padded address (indexed event topics). */
export function topicToAddress(topic: Hex): Address {
  return `0x${topic.slice(26)}` as Address;
}

const TRANSACTION_DEPOSITED = toEventSelector(
  "TransactionDeposited(address,address,uint256,bytes)",
);
/** The L2 messenger's event when a relayed bridge message reverted: it
 *  stays replayable on L2. */
const FAILED_RELAYED_MESSAGE = toEventSelector("FailedRelayedMessage(bytes32)");

/**
 * Where a deposit from Ethereum to an OP Stack chain stands, read as the
 * chains' bridge apps read it: the L2 transaction a deposit becomes has a
 * hash known in advance (viem's `getL2TransactionHashes`), and its receipt
 * says whether it arrived, and whether the bridge message it carried
 * executed.
 */
export async function getOpDepositStatus(
  module: Module,
  src: { chainId: number; logs: Log[] },
): Promise<"pending" | "done" | "failed" | "unknown"> {
  const [deposit, other] = matchingLogs(src.logs, {
    address: Object.values(OP_ROUTES).map((route) => route.portal),
    topics: [TRANSACTION_DEPOSITED],
  });
  if (other) return "unknown";
  const l2ChainId = Object.entries(OP_ROUTES).find(
    ([, route]) =>
      route.portal.toLowerCase() === deposit?.address.toLowerCase(),
  )?.[0];
  if (src.chainId !== mainnet.id || !deposit || !l2ChainId) return "unknown";
  try {
    const [hash] = getL2TransactionHashes({ logs: [deposit] });
    const l2 = await clientFor(module, Number(l2ChainId));
    const receipt = await destinationReceipt(l2, hash);
    if (!receipt) return "pending";
    if (receipt.status !== "success") return "failed";
    if (
      deposit.topics[2] &&
      topicToAddress(deposit.topics[2]).toLowerCase() === L2_MESSENGER
    ) {
      const [opaque] = decodeAbiParameters([{ type: "bytes" }], deposit.data);
      const check = relayCheck(L2_MESSENGER, decodeOpaqueData(opaque).data);
      const emitted = (topic: Hex) =>
        matchingLogs(receipt.logs, {
          address: check.address,
          topics: [topic, check.eventIdentifier],
        }).length > 0;
      // The original receipt never changes when a later replay succeeds.
      if (emitted(check.successTopic) || (await messageDelivered(l2, check)))
        return "done";
      return emitted(check.failureTopic) ? "failed" : "unknown";
    }
    const failed =
      matchingLogs(receipt.logs, {
        address: L2_MESSENGER,
        topics: [FAILED_RELAYED_MESSAGE],
      }).length > 0;
    return failed ? "failed" : "done";
  } catch {
    module.context?.signal?.throwIfAborted();
    return "unknown";
  }
}
