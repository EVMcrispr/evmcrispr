import type { Abi, AbiEvent, Address, Log } from "viem";
import {
  decodeEventLog,
  parseAbiItem,
  toEventSelector,
  zeroAddress,
} from "viem";

import type { BindingsManager } from "../BindingsManager";
import { ErrorException } from "../errors";
import type { EventCaptureNode, NodeInterpreter } from "../types";
import { abiValues } from "./abiNumbers";
import { applyDestructure } from "./destructure";
import type { Data } from "./value";

/**
 * A receipt-like object containing logs. We use a minimal type
 * to avoid coupling to viem's full TransactionReceipt type.
 */
export interface ReceiptWithLogs {
  logs: (Log & { chainId?: number })[];
}

/**
 * The address a chain logs native currency transfers from, from Glamsterdam
 * (EIP-7708): a `Transfer` shaped as ERC-20's for each transfer of value to
 * another account (the transaction's own first), a `Burn` for a balance a
 * selfdestruct removes. No contract can emit from it.
 */
export const NATIVE_LOG_ADDRESS = "0xfffffffffffffffffffffffffffffffffffffffe";

/** The events the native currency logs (EIP-7708). */
const NATIVE_EVENTS: Record<string, AbiEvent> = {
  Transfer: parseAbiItem(
    "event Transfer(address indexed from, address indexed to, uint256 value)",
  ) as AbiEvent,
  Burn: parseAbiItem(
    "event Burn(address indexed account, uint256 value)",
  ) as AbiEvent,
};

/** What a log of the native currency says: a transfer, or a balance a
 *  selfdestruct burned. */
export type NativeLog =
  | { event: "Transfer"; from: Address; to: Address; value: bigint }
  | { event: "Burn"; account: Address; value: bigint };

// viem compares the event selector as text. Hex case is immaterial.
const eventTopics = (topics: Log["topics"]): Log["topics"] => {
  const [signature, ...rest] = topics;
  return signature ? [signature.toLowerCase() as `0x${string}`, ...rest] : [];
};

/** Reads a log the chain itself emitted for its native currency (EIP-7708);
 *  undefined for any other log, a token's `Transfer` included. */
export function decodeNativeLog(
  log: Pick<Log, "address" | "topics" | "data">,
): NativeLog | undefined {
  if (log.address.toLowerCase() !== NATIVE_LOG_ADDRESS) return undefined;
  try {
    const { eventName, args } = decodeEventLog({
      abi: Object.values(NATIVE_EVENTS),
      topics: eventTopics(log.topics),
      data: log.data,
    });
    return { event: eventName, ...(args as object) } as NativeLog;
  } catch {
    return undefined;
  }
}

/** The native currency's own event: its signature is known. */
function nativeEventAbi(capture: EventCaptureNode): AbiEvent {
  const event = nativeEvent(capture.eventName);
  if (!event)
    throw new ErrorException(
      `the native currency logs no "${capture.eventName}" event: it logs Transfer and Burn (EIP-7708)`,
    );
  return event;
}

function inlineEvent(name: string, params: string[]): AbiEvent {
  const sig = `event ${name}(${params.join(",")})`;
  try {
    return parseAbiItem(sig) as AbiEvent;
  } catch (err) {
    throw new ErrorException(
      `invalid inline event signature "${sig}": ${(err as Error).message}`,
    );
  }
}

function missingEvent(name: string, abi?: Abi): never {
  throw new ErrorException(
    abi
      ? `event "${name}" not found in contract ABI`
      : `no ABI available for event "${name}" decoding (use inline signature e.g. ${name}(uint256,address))`,
  );
}

/** An ABI, or a way to get it when it turns out to be needed. */
type AbiSource =
  | Abi
  | undefined
  | ((chainId?: number) => Promise<Abi | undefined>);

const readAbi = async (source: AbiSource): Promise<Abi | undefined> =>
  typeof source === "function" ? source() : source;

const nativeEvent = (name: string) =>
  Object.hasOwn(NATIVE_EVENTS, name) ? NATIVE_EVENTS[name] : undefined;

/** A name alone need not select a single event. The log's first topic
 * distinguishes overloads without relying on the order of the ABI. */
function eventsIn(abi: Abi | undefined, name: string) {
  const events = abi?.filter(
    (item): item is AbiEvent => item.type === "event" && item.name === name,
  );
  if (!events?.length) return undefined;
  if (events.length === 1) return () => events[0];
  const byTopic = new Map(
    events.map((event) => [toEventSelector(event), event]),
  );
  return (log: Log) =>
    log.topics[0] && byTopic.get(log.topics[0].toLowerCase() as `0x${string}`);
}

const isNativeLog = (log: Log): boolean =>
  log.address.toLowerCase() === NATIVE_LOG_ADDRESS;

/** How a capture reads the logs of a receipt. */
interface LogReader {
  /** The event a log is read as; undefined when its emitter has none. */
  eventOf(log: Log): AbiEvent | undefined;
  /** Whether nobody knows what a log that does not match is. */
  unknown(log: Log): boolean;
}

/** One event for every log: the one an inline signature writes, or a named
 *  emitter's, from its ABI when that has it, else from the target's. */
async function singleEventReader(
  capture: EventCaptureNode,
  emitter: string | undefined,
  targetAbi: AbiSource,
  abiOf: (emitter: Address) => Promise<Abi | undefined>,
): Promise<LogReader> {
  const { eventName, eventParams } = capture;
  if (eventParams !== undefined || emitter === NATIVE_LOG_ADDRESS) {
    const event =
      eventParams !== undefined
        ? inlineEvent(eventName, eventParams)
        : nativeEventAbi(capture);
    return { eventOf: () => event, unknown: () => false };
  }
  const own = await abiOf(emitter as Address);
  const local = eventsIn(own, eventName);
  if (local) return { eventOf: local, unknown: () => false };
  const abi = (await readAbi(targetAbi)) ?? own;
  return {
    eventOf: eventsIn(abi, eventName) ?? missingEvent(eventName, abi),
    unknown: () => false,
  };
}

/** A bare event name: each log is read with its own emitter's ABI, else
 *  with the target's, and the native currency's with its known events. */
async function bareNameReader(
  { eventName }: EventCaptureNode,
  logs: Log[],
  targetAbi: AbiSource,
  abiOf: (emitter: Address) => Promise<Abi | undefined>,
): Promise<LogReader> {
  const emitters = [
    ...new Set(
      logs
        .filter((log) => !isNativeLog(log))
        .map((log) => log.address.toLowerCase() as Address),
    ),
  ];
  const abis = new Map(
    await Promise.all(
      emitters.map(async (emitter) => [emitter, await abiOf(emitter)] as const),
    ),
  );
  const local = new Map(
    emitters.map((e) => [e, eventsIn(abis.get(e), eventName)]),
  );
  const fallback = emitters.every((e) => local.get(e))
    ? undefined
    : eventsIn(await readAbi(targetAbi), eventName);
  const abiFor = (log: Log) => abis.get(log.address.toLowerCase() as Address);
  return {
    eventOf: (log) =>
      isNativeLog(log)
        ? nativeEvent(eventName)
        : (local.get(log.address.toLowerCase() as Address) ?? fallback)?.(log),
    unknown: (log) => !isNativeLog(log) && !abiFor(log),
  };
}

/** The arguments of a log read as an event, in the order the event declares
 *  them; undefined when the log is not that event. */
function decodeArgs(event: AbiEvent, log: Log): Data[] | undefined {
  try {
    const args =
      decodeEventLog({
        // Without their names: viem gives named arguments as an object, with
        // the indexed ones first.
        abi: [
          {
            ...event,
            inputs: event.inputs.map(({ name: _, ...input }) => input),
          },
        ],
        data: log.data,
        topics: eventTopics(log.topics),
      }).args ?? [];
    if (!Array.isArray(args)) return undefined;
    // Indexed dynamic and composite values are represented by topic hashes.
    const fields = event.inputs.map((input) =>
      input.indexed &&
      (input.type === "bytes" ||
        input.type === "string" ||
        input.type === "tuple" ||
        input.type.endsWith("]"))
        ? ({ type: "bytes32" } as const)
        : input,
    );
    return abiValues(fields, args);
  } catch {
    return undefined;
  }
}

/**
 * Resolve event captures from a transaction receipt.
 *
 * Decodes event logs and stores captured values as user bindings. `abiOf`
 * gives the ABI of the contract that emitted a log, undefined when it is
 * not known; `targetAbi`, the transaction target's, stands in for it.
 */
export async function resolveEventCaptures(
  receipt: ReceiptWithLogs,
  targetAbi: AbiSource,
  eventCaptures: EventCaptureNode[],
  bindingsManager: BindingsManager,
  interpretNode: NodeInterpreter,
  abiOf: (
    emitter: Address,
    chainId?: number,
  ) => Promise<Abi | undefined> = async () => undefined,
): Promise<void> {
  // Each emitter is asked for once per chain, an unpublished one too.
  const asked = new Map<string, Promise<Abi | undefined>>();
  const abiOn = (chainId?: number) => (emitter: Address) => {
    const key = `${chainId}:${emitter.toLowerCase()}`;
    let abi = asked.get(key);
    if (!abi) {
      abi = abiOf(emitter, chainId);
      asked.set(key, abi);
    }
    return abi;
  };

  for (const capture of eventCaptures) {
    let logs = receipt.logs;
    // The native currency (the zero address, what its symbol resolves to)
    // emits from the address EIP-7708 logs it from.
    let emitter: string | undefined;
    if (capture.contractFilter) {
      emitter = String(
        await interpretNode(capture.contractFilter),
      ).toLowerCase();
      if (emitter === zeroAddress) emitter = NATIVE_LOG_ADDRESS;
      logs = logs.filter((log) => log.address.toLowerCase() === emitter);
    }
    const native = emitter === NATIVE_LOG_ADDRESS;
    const bare = !emitter && capture.eventParams === undefined;
    // Resolve metadata on each action's chain, then read the original log
    // order so an occurrence index still counts across all the receipts.
    const groups = new Map<number | undefined, Log[]>();
    for (const log of logs) {
      const group = groups.get(log.chainId);
      if (group) group.push(log);
      else groups.set(log.chainId, [log]);
    }
    if (!logs.length) groups.set(receipt.logs[0]?.chainId, []);
    const readers = new Map<number | undefined, LogReader>();
    for (const [chainId, group] of groups) {
      const target =
        typeof targetAbi === "function" ? () => targetAbi(chainId) : targetAbi;
      const lookup = abiOn(chainId);
      const reader =
        bare ||
        (groups.size > 1 && !native && capture.eventParams === undefined)
          ? await bareNameReader(capture, group, target, lookup)
          : await singleEventReader(capture, emitter, target, lookup);
      readers.set(chainId, reader);
    }

    const knownNative = bare ? nativeEvent(capture.eventName) : undefined;
    const nativeTopic = knownNative && toEventSelector(knownNative);
    // Whether a contract emitted an event of the native one's signature,
    // which may be one that cannot be read.
    let fromContract = false;
    // The logs so far that may be the event, for all anyone knows.
    let unread = 0;
    const decodedLogs: { args: Data[]; native: boolean; unread: number }[] = [];
    for (const log of logs) {
      const isNative = isNativeLog(log);
      if (
        nativeTopic &&
        !isNative &&
        log.topics[0]?.toLowerCase() === nativeTopic
      )
        fromContract = true;
      const reader = readers.get(log.chainId)!;
      const event = reader.eventOf(log);
      const args = event && decodeArgs(event, log);
      if (args !== undefined)
        decodedLogs.push({ args, native: isNative, unread });
      else if (reader.unknown(log)) unread++;
    }

    if (decodedLogs.length === 0) {
      if (native)
        throw new ErrorException(
          `no ${capture.eventName} of the native currency in the transaction logs: a chain logs them from Glamsterdam (EIP-7708) on`,
        );
      // One of the logs may be it: says what would tell.
      if (unread > 0) missingEvent(capture.eventName);
      const filterInfo = capture.contractFilter
        ? ` from filtered contract`
        : "";
      throw new ErrorException(
        `event "${capture.eventName}" not found in transaction logs${filterInfo}`,
      );
    }

    // Without an emitter, a capture that matches both a native currency
    // transfer and a contract's event would take whichever came first, and
    // that differs between a chain that logs native transfers and one that
    // does not: it names the one it wants instead.
    if (
      decodedLogs.some((log) => log.native) &&
      (fromContract || decodedLogs.some((log) => !log.native))
    ) {
      throw new ErrorException(
        `event "${capture.eventName}" matches both a native currency transfer and a contract's event: name its emitter, the native symbol for the first (ETH:${capture.eventName}) or the contract for the second ($token:${capture.eventName})`,
      );
    }

    // A count is only right when every log before the one picked was read.
    const occurrenceIndex = capture.occurrence ?? 0;
    if (
      capture.occurrence !== undefined &&
      (decodedLogs[occurrenceIndex]?.unread ?? unread) > 0
    ) {
      throw new ErrorException(
        `cannot count to ${capture.eventName}#${occurrenceIndex}: a contract whose ABI is not published logged something before it. Name the emitter ($contract:${capture.eventName}#N) or write the signature (${capture.eventName}(uint256,address)#N)`,
      );
    }
    if (occurrenceIndex >= decodedLogs.length) {
      throw new ErrorException(
        `event "${capture.eventName}" occurrence #${occurrenceIndex} not found (only ${decodedLogs.length} emitted)`,
      );
    }

    const selectedLog = decodedLogs[occurrenceIndex];
    applyDestructure(
      capture.captures,
      selectedLog.args,
      `event ${capture.eventName}`,
      bindingsManager,
    );
  }
}
