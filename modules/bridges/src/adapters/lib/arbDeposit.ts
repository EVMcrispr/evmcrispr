import type { Module, ReceiptLog } from "@evmcrispr/sdk";
import {
  chainLabel,
  clientFor,
  ErrorException,
  extractRevertData,
  matchingLogs,
  phrase,
} from "@evmcrispr/sdk";
import type { Address, Hex, Log, PublicClient } from "viem";
import {
  concatHex,
  decodeAbiParameters,
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  hexToBigInt,
  keccak256,
  pad,
  parseAbi,
  size,
  slice,
  toEventSelector,
  toRlp,
} from "viem";
import { arbitrum } from "viem/chains";
import { ARB_BRIDGE, ARB_INBOX } from "../../addresses";
import { received } from "../../utils/phrases";
import { destinationReceipt } from "../../utils/receipts";
import type { ClaimPlan, SentTransfer, TransferStage } from "../types";

/**
 * Ethereum → Arbitrum deposits, read the way Arbitrum's bridge reads them
 * (`@arbitrum/sdk`'s `ParentToChildMessage`). A deposit is a message to
 * Arbitrum's Bridge: an ETH deposit lands as an Arbitrum transaction whose
 * hash is known in advance; a token deposit is a retryable ticket, created
 * on Arbitrum and redeemed there, automatically when its gas allows. A
 * ticket whose automatic redeem failed stays open for its lifetime (7
 * days) and anyone can redeem it: that is the deposit's claim.
 */

const bridgeAbi = parseAbi([
  "event MessageDelivered(uint256 indexed messageIndex, bytes32 indexed beforeInboxAcc, address inbox, uint8 kind, address sender, bytes32 messageDataHash, uint256 baseFeeL1, uint64 timestamp)",
]);
const inboxAbi = parseAbi([
  "event InboxMessageDelivered(uint256 indexed messageNum, bytes data)",
]);

/** ArbOS's retryable-ticket precompile on Arbitrum. */
export const ARB_RETRYABLE_TX: Address =
  "0x000000000000000000000000000000000000006E";
const retryableAbi = parseAbi([
  "event RedeemScheduled(bytes32 indexed ticketId, bytes32 indexed retryTxHash, uint64 indexed sequenceNum, uint64 donatedGas, address gasDonor, uint256 maxRefund, uint256 submissionFeeRefund)",
  "function getTimeout(bytes32 ticketId) view returns (uint256)",
  "function redeem(bytes32 ticketId) returns (bytes32)",
]);

const MESSAGE_DELIVERED = toEventSelector(bridgeAbi[0]);
const INBOX_MESSAGE_DELIVERED = toEventSelector(inboxAbi[0]);
const REDEEM_SCHEDULED = toEventSelector(retryableAbi[0]);

/** The Bridge's message kinds (`L1MessageType_*`). */
const KIND_RETRYABLE = 9;
const KIND_ETH_DEPOSIT = 12;

/** A ticket lives this long unless someone extends it. */
const RETRYABLE_LIFETIME_SECONDS = 7n * 24n * 3600n;
/** Arbitrum blocks per `eth_getLogs` call while looking for a redeem. */
const REDEEM_LOG_CHUNK = 200_000n;

export type ArbDepositMessage =
  | { kind: "eth"; l2TxHash: Hex }
  | { kind: "retryable"; ticketId: Hex };

/** A number as RLP wants it: minimal big-endian bytes, empty for zero. */
function rlpNumber(value: bigint): Hex {
  if (value === 0n) return "0x";
  const hex = value.toString(16);
  return `0x${hex.length % 2 ? `0${hex}` : hex}`;
}

/** The hash of the Arbitrum transaction an ETH deposit becomes. */
export function ethDepositTxHash(args: {
  chainId: number;
  messageNumber: bigint;
  from: Address;
  to: Address;
  value: bigint;
}): Hex {
  return keccak256(
    concatHex([
      "0x64",
      toRlp([
        rlpNumber(BigInt(args.chainId)),
        pad(rlpNumber(args.messageNumber), { size: 32 }),
        getAddress(args.from),
        getAddress(args.to),
        rlpNumber(args.value),
      ]),
    ]),
  );
}

function decodeRetryable(data: Hex) {
  const [
    dest,
    l2CallValue,
    l1Value,
    maxSubmissionFee,
    excessFeeRefund,
    callValueRefund,
    gasLimit,
    maxFeePerGas,
    dataLength,
  ] = decodeAbiParameters(
    Array.from({ length: 9 }, () => ({ type: "uint256" })),
    slice(data, 0, 9 * 32),
  ) as bigint[];
  if (dataLength !== BigInt(size(data) - 9 * 32))
    throw new ErrorException("Invalid length in an Arbitrum retryable ticket");
  return {
    dest,
    l2CallValue,
    l1Value,
    maxSubmissionFee,
    excessFeeRefund,
    callValueRefund,
    gasLimit,
    maxFeePerGas,
    callData: dataLength ? slice(data, 9 * 32) : ("0x" as Hex),
  };
}

const address = (word: bigint) =>
  getAddress(pad(rlpNumber(word), { size: 20 }));

/** A retryable ticket's id: the hash of the transaction that creates it. */
export function retryableTicketId(args: {
  chainId: number;
  messageNumber: bigint;
  /** The Bridge's `sender`: aliased when a contract sent it. */
  from: Address;
  l1BaseFee: bigint;
  data: Hex;
}): Hex {
  const {
    dest,
    l2CallValue,
    l1Value,
    maxSubmissionFee,
    excessFeeRefund,
    callValueRefund,
    gasLimit,
    maxFeePerGas,
    callData,
  } = decodeRetryable(args.data);
  return keccak256(
    concatHex([
      "0x69",
      toRlp([
        rlpNumber(BigInt(args.chainId)),
        pad(rlpNumber(args.messageNumber), { size: 32 }),
        getAddress(args.from),
        rlpNumber(args.l1BaseFee),
        rlpNumber(l1Value),
        rlpNumber(maxFeePerGas),
        rlpNumber(gasLimit),
        // A zero destination is ArbOS's nil.
        dest === 0n ? "0x" : address(dest),
        rlpNumber(l2CallValue),
        address(callValueRefund),
        rlpNumber(maxSubmissionFee),
        address(excessFeeRefund),
        callData,
      ]),
    ]),
  );
}

/** Pair each inbox body with the bridge event of the same message number. */
function arbMessages(logs: (ReceiptLog | Log)[]) {
  const delivered = matchingLogs(logs, {
    address: ARB_BRIDGE,
    topics: [MESSAGE_DELIVERED],
  }).map(
    (log) =>
      decodeEventLog({
        abi: bridgeAbi,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      }).args,
  );
  const inbox = matchingLogs(logs, {
    address: ARB_INBOX,
    topics: [INBOX_MESSAGE_DELIVERED],
  }).map(
    (log) =>
      decodeEventLog({
        abi: inboxAbi,
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      }).args,
  );
  return delivered.flatMap((message) => {
    if (getAddress(message.inbox) !== getAddress(ARB_INBOX)) return [];
    const body = inbox.find((m) => m.messageNum === message.messageIndex);
    if (!body) return [];
    if (keccak256(body.data) !== message.messageDataHash.toLowerCase())
      throw new ErrorException(
        "Arbitrum message data does not match the Bridge event",
      );
    return [{ ...message, data: body.data }];
  });
}

function ethCredit(data: Hex) {
  if (size(data) !== 52)
    throw new ErrorException("Invalid Arbitrum ETH deposit");
  return {
    to: getAddress(slice(data, 0, 20)),
    value: hexToBigInt(slice(data, 20)),
  };
}

/** Replay exactly what was sent, including the gateway's alias, call
 * value and token-specific data. The Bridge already applied any alias. */
export function arbDelivery(log: ReceiptLog, txLogs: ReceiptLog[]) {
  const index = hexToBigInt(log.topics[1]);
  const message = arbMessages(txLogs).find((m) => m.messageIndex === index);
  if (!message) return;
  if (message.kind === KIND_ETH_DEPOSIT)
    return { kind: "eth" as const, ...ethCredit(message.data) };
  if (message.kind === KIND_RETRYABLE) {
    const { dest, l2CallValue, callData } = decodeRetryable(message.data);
    return {
      kind: "retryable" as const,
      from: message.sender,
      to: address(dest),
      value: l2CallValue,
      data: callData,
    };
  }
}

/** The deposits an Ethereum transaction sent to Arbitrum One. */
export function findArbDeposits(
  logs: (ReceiptLog | Log)[],
): ArbDepositMessage[] {
  const found: ArbDepositMessage[] = [];
  for (const message of arbMessages(logs)) {
    if (message.kind === KIND_ETH_DEPOSIT) {
      found.push({
        kind: "eth",
        l2TxHash: ethDepositTxHash({
          chainId: arbitrum.id,
          messageNumber: message.messageIndex,
          from: message.sender,
          ...ethCredit(message.data),
        }),
      });
    } else if (message.kind === KIND_RETRYABLE) {
      found.push({
        kind: "retryable",
        ticketId: retryableTicketId({
          chainId: arbitrum.id,
          messageNumber: message.messageIndex,
          from: message.sender,
          l1BaseFee: message.baseFeeL1,
          data: message.data,
        }),
      });
    }
  }
  return found;
}

export type ArbDepositPhase =
  /** Not on Arbitrum yet. */
  | "pending"
  /** Arrived (an ETH deposit), or its ticket was redeemed. */
  | "done"
  /** The ticket is open: its automatic redeem failed, redeem it. */
  | "redeemable"
  /** The ticket could not be created, or expired unredeemed. */
  | "failed";

async function ethPhase(l2: PublicClient, hash: Hex): Promise<ArbDepositPhase> {
  const receipt = await destinationReceipt(l2, hash);
  if (!receipt) return "pending";
  return receipt.status === "success" ? "done" : "failed";
}

/** Whether one of the given redeems ran and succeeded. */
async function anyRedeemed(l2: PublicClient, logs: Log[]) {
  for (const log of logs) {
    const retryTxHash = log.topics[2] as Hex | undefined;
    if (!retryTxHash) continue;
    if ((await destinationReceipt(l2, retryTxHash))?.status === "success")
      return true;
  }
  return false;
}

async function retryablePhase(
  l2: PublicClient,
  ticketId: Hex,
): Promise<ArbDepositPhase> {
  const creation = await destinationReceipt(l2, ticketId);
  if (!creation) return "pending";
  if (creation.status !== "success") return "failed";
  const scheduledIn = (logs: Log[]) =>
    matchingLogs(logs, {
      address: ARB_RETRYABLE_TX,
      topics: [REDEEM_SCHEDULED, ticketId],
    });
  // The automatic redeem, scheduled by the creation itself.
  if (await anyRedeemed(l2, scheduledIn(creation.logs))) return "done";

  const head = await l2.getBlock();
  const open = await l2
    .readContract({
      address: ARB_RETRYABLE_TX,
      abi: retryableAbi,
      functionName: "getTimeout",
      args: [ticketId],
    })
    .then((timeout) => timeout >= head.timestamp)
    // NoTicketWithID: redeemed or expired.
    .catch((error) => {
      if (extractRevertData(error)?.toLowerCase() === "0x80698456")
        return false;
      throw error;
    });
  if (open) return "redeemable";

  // Gone: a later, manual redeem, or it expired. Look for the redeem over
  // the ticket's lifetime.
  const created = await l2.getBlock({ blockNumber: creation.blockNumber });
  const end = created.timestamp + RETRYABLE_LIFETIME_SECONDS;
  for (let from = creation.blockNumber; from <= head.number; ) {
    const to =
      from + REDEEM_LOG_CHUNK - 1n < head.number
        ? from + REDEEM_LOG_CHUNK - 1n
        : head.number;
    const logs = await l2.getLogs({
      address: ARB_RETRYABLE_TX,
      event: retryableAbi[0],
      args: { ticketId },
      fromBlock: from,
      toBlock: to,
    });
    if (await anyRedeemed(l2, scheduledIn(logs as unknown as Log[])))
      return "done";
    const reached = await l2.getBlock({ blockNumber: to });
    // A ticket may have been extended; past twice its lifetime, it is
    // safe to call it expired.
    if (reached.timestamp > end + RETRYABLE_LIFETIME_SECONDS) break;
    from = to + 1n;
  }
  return "failed";
}

/** Where every deposit of the transaction stands, the least advanced first. */
export async function getArbDepositPhase(
  module: Module,
  logs: Log[],
): Promise<{ phase: ArbDepositPhase; redeemable: Hex[] } | undefined> {
  const deposits = findArbDeposits(logs);
  if (deposits.length === 0) return undefined;
  const l2 = await clientFor(module, arbitrum.id);
  const phases = await Promise.all(
    deposits.map(async (deposit) =>
      deposit.kind === "eth"
        ? {
            deposit,
            phase: await ethPhase(l2, deposit.l2TxHash),
          }
        : { deposit, phase: await retryablePhase(l2, deposit.ticketId) },
    ),
  );
  const order: ArbDepositPhase[] = ["failed", "redeemable", "pending", "done"];
  const phase = order.find((p) => phases.some((d) => d.phase === p)) ?? "done";
  return {
    phase,
    redeemable: phases.flatMap((d) =>
      d.phase === "redeemable" && d.deposit.kind === "retryable"
        ? [d.deposit.ticketId]
        : [],
    ),
  };
}

/** A deposit's stage for its box; undefined when the transaction sends
 *  nothing to Arbitrum. */
export async function arbDepositStage(
  module: Module,
  logs: Log[],
  sent: SentTransfer,
): Promise<TransferStage | undefined> {
  const state = await getArbDepositPhase(module, logs);
  if (!state) return undefined;
  const on = chainLabel(arbitrum.id);
  switch (state.phase) {
    case "done":
      return { over: 1, end: "done", detail: received(sent) };
    case "redeemable":
      return {
        over: 0,
        end: "failed",
        detail: phrase(
          "The automatic redeem failed. Run `bridges:claim` on $chain within 7 days",
          { chain: on },
        ),
      };
    case "failed":
      return {
        over: 0,
        end: "failed",
        detail: findArbDeposits(logs).some((d) => d.kind === "retryable")
          ? phrase(
              "Its ticket on $chain could not be created, or expired unredeemed",
              { chain: on },
            )
          : phrase("The deposit failed on $chain", { chain: on }),
      };
    default:
      return {
        over: 0,
        detail: findArbDeposits(logs).some((d) => d.kind === "retryable")
          ? phrase("Waiting for its ticket on $chain", { chain: on })
          : phrase("On its way to $chain", { chain: on }),
      };
  }
}

/** Redeem the open tickets of a deposit, on Arbitrum. */
export async function buildArbDepositClaim(
  module: Module,
  logs: Log[],
): Promise<ClaimPlan> {
  const state = await getArbDepositPhase(module, logs);
  if (!state) {
    throw new ErrorException(
      `this transaction sends nothing to ${chainLabel(arbitrum.id)}`,
    );
  }
  if (state.redeemable.length === 0) {
    const why: Record<ArbDepositPhase, string> = {
      pending: `it hasn't reached ${chainLabel(arbitrum.id)} yet; deposits arrive within minutes`,
      done: `it already arrived on ${chainLabel(arbitrum.id)}`,
      failed: !findArbDeposits(logs).some((d) => d.kind === "retryable")
        ? "the ETH deposit failed"
        : `its retryable ticket could not be created, or expired unredeemed after 7 days, so it can no longer be redeemed`,
      redeemable: "",
    };
    throw new ErrorException(
      `this deposit has nothing to redeem: ${why[state.phase]}`,
    );
  }
  return {
    actions: state.redeemable.map((ticketId) => ({
      to: ARB_RETRYABLE_TX,
      data: encodeFunctionData({
        abi: retryableAbi,
        functionName: "redeem",
        args: [ticketId],
      }),
    })),
    step: { does: "redeem its ticket", noun: "redeem" },
    before: 1,
  };
}
