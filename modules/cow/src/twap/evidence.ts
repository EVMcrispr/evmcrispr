import { matchingLogs } from "@evmcrispr/sdk";
import type { Block, Hex, PublicClient, TransactionReceipt } from "viem";
import { decodeEventLog, isAddressEqual, isHash, parseAbi } from "viem";
import { COW_SETTLEMENT } from "../order/api";
import { accountTrades, indexedOrders } from "./api";
import { COMPOSABLE_COW, cowAbi, decodeSchedule, orderHash } from "./cow";
import { pagedLogs } from "./logs";
import { uidPart } from "./parts";
import type { TwapReference } from "./types";

export const settlementAbi = parseAbi([
  "event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)",
  "function filledAmount(bytes uid) view returns (uint256)",
]);
export type ObservationBlock = Block & { number: bigint; hash: Hex };
type Position = { blockNumber: bigint; logIndex: number };
export interface Registration extends Position {
  start: bigint;
  transactionHash: Hex;
  removed?: Position;
}
export interface PartFill {
  index: number;
  uid: Hex;
  sellAmount: string;
  buyAmount: string;
  feeAmount: string;
  transactionHash: Hex;
  blockNumber: string;
  blockHash: Hex;
}
export interface FillEvidence {
  registration: Registration | null;
  fills: Map<number, PartFill>;
  complete: boolean;
  reasons: string[];
  discovery: "observed" | "not-observed" | "unavailable" | "skipped";
}
const before = (a: Position, b: Position) =>
  a.blockNumber < b.blockNumber ||
  (a.blockNumber === b.blockNumber && a.logIndex < b.logIndex);

export async function canonicalReceipt(
  client: PublicClient,
  hash: Hex,
  block: ObservationBlock,
  signal?: AbortSignal,
): Promise<TransactionReceipt> {
  const receipt = await client.getTransactionReceipt({ hash });
  signal?.throwIfAborted();
  if (receipt.transactionHash?.toLowerCase() !== hash.toLowerCase())
    throw new Error("Receipt does not match the requested transaction");
  if (receipt.status !== "success" || receipt.blockNumber > block.number)
    throw new Error("Settlement is not in the observation block history");
  const canonical = await client.getBlock({ blockNumber: receipt.blockNumber });
  signal?.throwIfAborted();
  if (canonical.hash !== receipt.blockHash)
    throw new Error("Receipt was reorganized");
  return receipt;
}

function matchesReceipt(
  receipt: TransactionReceipt,
  log: TransactionReceipt["logs"][number],
) {
  return (
    !log.removed &&
    log.transactionHash === receipt.transactionHash &&
    log.blockHash === receipt.blockHash &&
    log.blockNumber === receipt.blockNumber &&
    log.transactionIndex === receipt.transactionIndex
  );
}

/** A filtered log and a receipt must agree on both position and payload. */
function inReceipt(
  receipt: TransactionReceipt,
  log: TransactionReceipt["logs"][number],
) {
  return (
    matchesReceipt(receipt, log) &&
    receipt.logs.some(
      (entry) =>
        matchesReceipt(receipt, entry) &&
        entry.logIndex === log.logIndex &&
        isAddressEqual(entry.address, log.address) &&
        entry.data === log.data &&
        entry.topics.length === log.topics.length &&
        entry.topics.every((topic, i) => topic === log.topics[i]),
    )
  );
}

const registeredAt = (
  client: PublicClient,
  ref: TwapReference,
  blockNumber: bigint,
) =>
  client.readContract({
    address: COMPOSABLE_COW,
    abi: cowAbi,
    functionName: "singleOrders",
    args: [ref.owner, ref.orderHash],
    blockNumber,
  });

/** The first block in (lo, hi] where `test` holds, given it holds at hi and
 * not at lo. */
async function firstBlock(
  lo: bigint,
  hi: bigint,
  test: (block: bigint) => Promise<boolean>,
): Promise<bigint> {
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (await test(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Where and when the order was registered. A Safe runs any calls through
 * any route, so its execution history proves nothing; ComposableCoW does. Only the Safe can
 * have registered it (`ConditionalOrderCreated` names `msg.sender`), and the
 * handler reads its mining-time start from the cabinet the registration
 * wrote. The registration is the newest creation event, read newest blocks
 * first; a removal is found by bisection between it and the head.
 */
export async function findRegistration(
  client: PublicClient,
  ref: TwapReference,
  block: ObservationBlock,
  signal?: AbortSignal,
): Promise<Registration> {
  let createdIn: bigint | undefined;
  let to = block.number;
  let width = 5000n;
  const isRegistration = (log: {
    removed: boolean;
    args: { owner: Hex; params: TwapReference["params"] };
  }) =>
    !log.removed &&
    isAddressEqual(log.args.owner, ref.owner) &&
    orderHash(log.args.params) === ref.orderHash;
  for (let requests = 0; requests < 100; requests++) {
    signal?.throwIfAborted();
    const from = to >= width ? to - width + 1n : 0n;
    let logs;
    try {
      logs = matchingLogs(
        await client.getLogs({
          address: COMPOSABLE_COW,
          event: cowAbi[8],
          args: { owner: ref.owner },
          fromBlock: from,
          toBlock: to,
          strict: true,
        }),
        { address: COMPOSABLE_COW },
      );
    } catch {
      if (width === 1n) throw new Error("RPC history unavailable");
      width = width / 2n || 1n;
      continue;
    }
    signal?.throwIfAborted();
    for (const log of logs) {
      if (
        log.blockNumber < from ||
        log.blockNumber > to ||
        !isRegistration(log)
      )
        continue;
      if (createdIn === undefined || log.blockNumber > createdIn)
        createdIn = log.blockNumber;
    }
    if (createdIn !== undefined) break;
    if (from === 0n) break;
    to = from - 1n;
  }
  if (createdIn === undefined)
    throw new Error("TWAP registration not found in the Safe's history");
  const created = matchingLogs(
    await client.getLogs({
      address: COMPOSABLE_COW,
      event: cowAbi[8],
      args: { owner: ref.owner },
      fromBlock: createdIn,
      toBlock: createdIn,
      strict: true,
    }),
    { address: COMPOSABLE_COW },
  ).filter(isRegistration);
  signal?.throwIfAborted();
  if (created.length !== 1)
    throw new Error("Missing or ambiguous TWAP registration history");
  const [log] = created;
  const receipt = await canonicalReceipt(
    client,
    log.transactionHash,
    block,
    signal,
  );
  if (log.blockNumber !== createdIn || !inReceipt(receipt, log))
    throw new Error("TWAP registration does not match its receipt");
  const schedule = decodeSchedule(ref.params);
  let start = schedule.t0;
  if (start === 0n) {
    const cabinet = await client.readContract({
      address: COMPOSABLE_COW,
      abi: cowAbi,
      functionName: "cabinet",
      args: [ref.owner, ref.orderHash],
      blockNumber: createdIn,
    });
    start = BigInt(cabinet);
    if (start === 0n)
      throw new Error("TWAP mining-time start was not recorded");
  }
  const registration: Registration = {
    start,
    blockNumber: log.blockNumber,
    logIndex: log.logIndex,
    transactionHash: log.transactionHash,
  };
  const registered = async (n: bigint) => {
    signal?.throwIfAborted();
    return registeredAt(client, ref, n);
  };
  if (!(await registered(block.number))) {
    // Registered and removed in one block: its bisection has no lower end.
    const removedIn = (await registered(createdIn))
      ? await firstBlock(
          createdIn,
          block.number,
          async (n) => !(await registered(n)),
        )
      : createdIn;
    // Fills settle against a valid signature, so one in the removal block
    // preceded the removal.
    registration.removed = {
      blockNumber: removedIn,
      logIndex: Number.MAX_SAFE_INTEGER,
    };
  }
  signal?.throwIfAborted();
  return registration;
}

export function receiptFills(
  receipt: TransactionReceipt,
  ref: TwapReference,
  registration: Registration,
): PartFill[] {
  const schedule = decodeSchedule(ref.params);
  const fills: PartFill[] = [];
  for (const log of receipt.logs) {
    if (
      !matchesReceipt(receipt, log) ||
      !isAddressEqual(log.address, COW_SETTLEMENT) ||
      !before(registration, log) ||
      (registration.removed && !before(log, registration.removed))
    )
      continue;
    let trade;
    try {
      trade = decodeEventLog({
        abi: settlementAbi,
        eventName: "Trade",
        topics: log.topics,
        data: log.data,
      }).args;
    } catch {
      continue;
    }
    const index = uidPart(ref, registration.start, trade.orderUid);
    if (
      index === null ||
      !isAddressEqual(trade.owner, ref.owner) ||
      !isAddressEqual(trade.sellToken, schedule.sellToken) ||
      !isAddressEqual(trade.buyToken, schedule.buyToken)
    )
      continue;
    if (
      trade.sellAmount !== schedule.partSellAmount ||
      trade.buyAmount < schedule.minPartLimit ||
      trade.feeAmount !== 0n
    )
      throw new Error("Settlement evidence conflicts with the TWAP order");
    fills.push({
      index: Number(index),
      uid: trade.orderUid,
      sellAmount: trade.sellAmount.toString(),
      buyAmount: trade.buyAmount.toString(),
      feeAmount: trade.feeAmount.toString(),
      transactionHash: receipt.transactionHash,
      blockNumber: receipt.blockNumber.toString(),
      blockHash: receipt.blockHash,
    });
  }
  return fills;
}

export async function collectEvidence(
  client: PublicClient,
  ref: TwapReference,
  block: ObservationBlock,
  external = false,
  /** Aborted: throw before the next CoW API call instead of making it. */
  signal?: AbortSignal,
): Promise<FillEvidence> {
  const result: FillEvidence = {
    registration: null,
    fills: new Map(),
    complete: false,
    reasons: [],
    discovery: external ? "not-observed" : "skipped",
  };
  try {
    result.registration = await findRegistration(client, ref, block, signal);
  } catch (err) {
    signal?.throwIfAborted();
    result.reasons.push(
      err instanceof Error ? err.message : "Registration history unavailable",
    );
    return result;
  }
  signal?.throwIfAborted();
  const registration = result.registration;
  // Request-local cache only: never reuse a receipt from an earlier chain head.
  const receipts = new Map<Hex, Promise<TransactionReceipt>>();
  const disputed = new Set<number>();
  const verify = async (hash: Hex) => {
    const receipt = await canonicalReceipt(client, hash, block, signal);
    for (const fill of receiptFills(receipt, ref, registration)) {
      if (disputed.has(fill.index)) continue;
      if (result.fills.has(fill.index)) {
        // Never let an API retry or a second page reinstate a disputed fill.
        result.fills.delete(fill.index);
        disputed.add(fill.index);
        result.reasons.push("Conflicting settlements for one TWAP part");
        continue;
      }
      result.fills.set(fill.index, fill);
    }
    return receipt;
  };
  // Cache verification failures as well. If a hint's receipt fails to
  // decode, finding it again in the log scan cannot prove zero fills.
  const consume = async (hash: Hex) => {
    signal?.throwIfAborted();
    const key = hash.toLowerCase() as Hex;
    const previous = receipts.get(key);
    if (previous) return previous;
    if (receipts.size >= 1000)
      throw new Error("Receipt verification budget exhausted");
    const pending = verify(key);
    receipts.set(key, pending);
    return pending;
  };
  const consumeBatch = async (hashes: Hex[]) => {
    const outcomes = await Promise.allSettled(hashes.map(consume));
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  };
  if (external) {
    signal?.throwIfAborted();
    try {
      for (let offset = 0; offset < 1000; offset += 100) {
        if (signal?.aborted) break;
        const rows = await indexedOrders(
          ref.chainId,
          ref.owner,
          offset,
          signal,
        );
        if (
          rows.some(
            (row) =>
              row.chainId === ref.chainId &&
              typeof row.owner === "string" &&
              row.owner.toLowerCase() === ref.owner.toLowerCase() &&
              row.hash === ref.orderHash &&
              row.txHash === registration.transactionHash,
          )
        ) {
          result.discovery = "observed";
          break;
        }
        if (rows.length < 100) break;
      }
    } catch {
      result.discovery = "unavailable";
    }
    signal?.throwIfAborted();
    try {
      for (let offset = 0; offset < 1000; offset += 100) {
        if (signal?.aborted) break;
        const trades = await accountTrades(
          ref.chainId,
          ref.owner,
          offset,
          signal,
        );
        const hashes = new Set(
          trades
            .filter(
              (trade) =>
                uidPart(ref, registration.start, trade.orderUid) !== null &&
                typeof trade.txHash === "string" &&
                isHash(trade.txHash),
            )
            .map((trade) => trade.txHash as Hex),
        );
        // Four concurrent receipt reads, regardless of the API page size.
        const queue = [...hashes];
        for (let i = 0; i < queue.length; i += 4)
          await consumeBatch(queue.slice(i, i + 4));
        if (trades.length < 100) break;
      }
    } catch {
      /* API hints cannot establish absence; scan canonical logs below. */
    }
    signal?.throwIfAborted();
  }
  const total = decodeSchedule(ref.params).n;
  if (BigInt(result.fills.size) === total) {
    result.complete = true;
    return result;
  }
  const page = await pagedLogs(
    async (fromBlock, toBlock) => {
      return matchingLogs(
        await client.getLogs({
          address: COW_SETTLEMENT,
          event: settlementAbi[0],
          args: { owner: ref.owner },
          fromBlock,
          toBlock,
          strict: true,
        }),
        { address: COW_SETTLEMENT },
      );
    },
    registration.blockNumber,
    registration.removed?.blockNumber ?? block.number,
    signal,
  );
  signal?.throwIfAborted();
  try {
    const logs = page.logs.filter(
      (log) =>
        !log.removed &&
        isAddressEqual(log.args.owner, ref.owner) &&
        before(registration, log) &&
        (!registration.removed || before(log, registration.removed)) &&
        uidPart(ref, registration.start, log.args.orderUid) !== null,
    );
    const hashes = [
      ...new Set(logs.map((log) => log.transactionHash.toLowerCase() as Hex)),
    ];
    for (let i = 0; i < hashes.length; i += 4)
      await consumeBatch(hashes.slice(i, i + 4));
    signal?.throwIfAborted();
    for (const log of logs) {
      const receipt = await receipts.get(
        log.transactionHash.toLowerCase() as Hex,
      );
      if (!receipt || !inReceipt(receipt, log))
        throw new Error("TWAP settlement does not match its receipt");
    }
    result.complete = page.complete && !disputed.size;
    if (!page.complete) result.reasons.push(page.reason!);
  } catch (err) {
    signal?.throwIfAborted();
    result.reasons.push(
      err instanceof Error ? err.message : "Receipt verification failed",
    );
  }
  return result;
}
