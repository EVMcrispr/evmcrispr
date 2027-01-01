import type {
  Phrase,
  SimulatedTransfer,
  TaskEvent,
  TaskKind,
} from "@evmcrispr/sdk";
import {
  bytes,
  chainLabel,
  checkReal,
  defineTaskKind,
  ErrorException,
  Num,
  openTask,
  phrase,
  reference,
  resolveChainId,
  simulatedTransfers,
  type TaskReference,
  taskOf,
} from "@evmcrispr/sdk";
import type { Hex } from "viem";
import type Bridges from "..";
import type { BridgeAdapter, SentTransfer } from "../adapters/types";
import { simulatedAdapter, transferLogs } from "./detect";
import { sentHash, transferReading } from "./follow";
import { assertTxHash, type SourceEvents } from "./receipts";

/** A transfer that `bridges:bridge` made. */
export interface BridgedTransfer extends SentTransfer {
  adapter: BridgeAdapter;
  srcChainId: number;
  number: number;
  /** The transaction that sent it, once it is in a block. */
  sent?: Hex;
}

/** Which one it is of those its transaction holds: undefined for a group
 *  that is followed as one, and when other calls of the transaction made
 *  some too, as nothing tells which are whose. */
export function indexOf(
  module: Bridges,
  { adapter, number, sent }: BridgedTransfer,
  src: SourceEvents,
): number | undefined {
  const logs = transferLogs(adapter, src);
  if (!sent || logs.length < 2 || adapter.groupsTransfers?.(src, logs))
    return undefined;
  const own = module.sentWith(adapter, sent);
  return own.length === logs.length
    ? own.filter((other) => other < number).length
    : undefined;
}

/** What its transaction sent on the fork, as far as it is this transfer. */
function onFork(module: Bridges, transfer: BridgedTransfer) {
  const { adapter, srcChainId, sent } = transfer;
  const found =
    sent && simulatedAdapter(module, sent, srcChainId, adapter.name);
  if (!found)
    throw new ErrorException(
      "the simulation has no transfer of its transaction: one that was sent before it goes on only on its chain",
    );
  if (!found.ambiguous) return found.transfers;
  const index = indexOf(module, transfer, found.src);
  if (index === undefined)
    throw new ErrorException(
      "its transaction holds other transfers too, and nothing tells which is this one",
    );
  return simulatedAdapter(module, sent, srcChainId, adapter.name, index)!
    .transfers;
}

const goesOn = (
  description: string,
  says: (transfer: SimulatedTransfer) => Phrase,
): TaskEvent<Bridges, BridgedTransfer> => ({
  description,
  async run(module, transfer, { report }) {
    for (const one of onFork(module, transfer)) await one.advance(report);
    const over = onFork(module, transfer);
    return { detail: says(over[0]), value: [] };
  },
});

const arrived = ({ dstChainId }: SimulatedTransfer) =>
  phrase("Arrived on $chain", { chain: chainLabel(dstChainId) });

const common = {
  noun: "transfer",
  relayed: true,
  reading: (module: Bridges, transfer: BridgedTransfer) =>
    transferReading(module, transfer.adapter, transfer.srcChainId, transfer, {
      hash: transfer.sent,
      index: (src) => indexOf(module, transfer, src),
    }),
};

/** One that others deliver. */
const delivered: TaskKind<Bridges, BridgedTransfer> = defineTaskKind({
  ...common,
  id: "bridges:transfer",
  completes: "deliver",
  events: { deliver: goesOn("It arrives on its chain", arrived) },
});

/** One that the script claims, once it can. */
const claimed: TaskKind<Bridges, BridgedTransfer> = defineTaskKind({
  ...common,
  id: "bridges:claimed-transfer",
  completes: "ready",
  events: {
    ready: goesOn(
      "It can be claimed: it was attested, or its proof is accepted",
      (transfer) =>
        transfer.state === "done"
          ? arrived(transfer)
          : phrase("Ready. Run `bridges:claim` on $chain to receive it", {
              chain: chainLabel(transfer.dstChainId),
            }),
    ),
  },
});

/** The task of a transfer that is about to be sent. */
export function transferTask(
  module: Bridges,
  title: Phrase,
  made: Omit<BridgedTransfer, "number">,
): TaskReference<BridgedTransfer> {
  const transfer = { ...made, number: module.nextTransfer() };
  const { adapter, number, srcChainId, dstChainId } = transfer;
  const task: TaskReference<BridgedTransfer> = reference(
    module,
    adapter.requiresClaim(srcChainId, dstChainId) ? claimed : delivered,
    {
      id: String(number),
      title,
      chainId: srcChainId,
      data: transfer,
      value: () => transfer.sent && bytes(transfer.sent),
      started(receipt) {
        const hash = sentHash(receipt);
        if (!hash) return;
        module.sendsWith(adapter, hash, number);
        transfer.sent = hash;
        openTask(task);
      },
    },
  );
  return task;
}

/** The transfer that an argument names, when it is one and not a hash. */
function namedTransfer(value: unknown): BridgedTransfer | undefined {
  const task = taskOf(value);
  if (!task) return undefined;
  if (task.kind.id !== delivered.id && task.kind.id !== claimed.id)
    throw new ErrorException(
      `a bridge transfer is expected, and this is another ${task.kind.noun}`,
    );
  checkReal(task);
  return task.data as BridgedTransfer;
}

/** What `@bridges:status` and `bridges:claim` are given to find a transfer. */
export function givenTransfer(
  module: Bridges,
  value: unknown,
  given: { index?: unknown; fromChain?: unknown; using?: string },
) {
  const index =
    given.index === undefined ? undefined : Num(given.index as Num).toNumber();
  if (index !== undefined && (!Number.isSafeInteger(index) || index < 0))
    throw new ErrorException("[index] counts from 0");
  const transfer = namedTransfer(value);
  if (transfer && !transfer.sent)
    throw new ErrorException("the transfer was not sent yet");
  const fromChain =
    given.fromChain === undefined
      ? undefined
      : resolveChainId(given.fromChain as string);
  return {
    hash: transfer?.sent ?? assertTxHash(String(value)),
    fromChain: fromChain ?? transfer?.srcChainId,
    using: given.using ?? transfer?.adapter.name,
    index,
    /** Which one the task is of those its transaction holds. */
    named: transfer && ((src?: SourceEvents) => indexIn(module, transfer, src)),
  };
}

/** Its index, in a receipt or in what the simulation has of it. */
function indexIn(
  module: Bridges,
  transfer: BridgedTransfer,
  src?: SourceEvents,
): number | undefined {
  const [own] = src ? [] : simulatedTransfers(module, transfer.sent!);
  const events = src ?? (own && { chainId: own.srcChainId, logs: own.txLogs });
  return events && indexOf(module, transfer, events);
}
