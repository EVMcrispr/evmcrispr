import type {
  Num,
  TaskEventContext,
  TaskKind,
  TaskOutcome,
} from "@evmcrispr/sdk";
import {
  checkReal,
  defineTaskKind,
  ErrorException,
  hasStarted,
  Num as num,
  phrase,
  simulatedOutcome,
  type TaskReference,
  type TerminalAction,
} from "@evmcrispr/sdk";
import type { PublicClient } from "viem";
import type Cow from "..";
import { fetchCowOrder } from "./api";
import type { PlacedOrder } from "./sim";
import { cancelActions, releaseOrder, simCowFill, tradeOf } from "./sim";
import { isConsistent, orderReading, traded } from "./watch";

const FAILURE = {
  signed: "Approval failed",
  presigned: "Not pre-signed",
  ethFlow: "Not placed",
};

const EXPIRED: TaskOutcome = {
  detail: phrase("Expired without a fill"),
  refusal: "Expired",
};

const isOver = async (client: PublicClient, { validTo }: PlacedOrder) =>
  (await client.getBlock()).timestamp > BigInt(validTo);

/** It trades no more: what it sells is free again, and a native sell gets
 *  its amount back. */
async function giveUp(
  module: Cow,
  placed: PlacedOrder,
  { act }: TaskEventContext,
  by: "owner" | "anyone",
) {
  await act(placed.chainId, async () => cancelActions(placed, by));
  await releaseOrder(module, placed);
}

async function expire(
  module: Cow,
  placed: PlacedOrder,
  context: TaskEventContext,
): Promise<TaskOutcome> {
  // CoW refunds the native sells that expire.
  if (placed.ethFlow) await giveUp(module, placed, context, "anyone");
  else await releaseOrder(module, placed);
  return EXPIRED;
}

/** What a fill trades: the side the order fixes, and the other at its limit
 *  unless an option says better. */
function amounts(
  { order }: PlacedOrder,
  { received, spent }: TaskEventContext["options"],
) {
  const selling = order.kind === "sell";
  if (selling && spent !== undefined)
    throw new ErrorException(
      "a sell spends what the order says: give what it gets with --received",
    );
  if (!selling && received !== undefined)
    throw new ErrorException(
      "a buy gets what the order says: give what it costs with --spent",
    );
  const sold =
    spent === undefined ? order.sellAmount : num(spent as Num).toBigInt();
  const bought =
    received === undefined ? order.buyAmount : num(received as Num).toBigInt();
  if (bought < order.buyAmount)
    throw new ErrorException(
      `--received must be at least the order's limit, ${order.buyAmount}`,
    );
  if (sold > order.sellAmount || sold <= 0n)
    throw new ErrorException(
      `--spent must be positive and at most the order's limit, ${order.sellAmount}`,
    );
  return { sold, bought };
}

/** A CoW order, from where it can be filled until it was, was cancelled or
 *  expired. */
export const cowOrder: TaskKind<Cow, PlacedOrder> = defineTaskKind({
  id: "cow:order",
  noun: "order",
  outputs: [
    {
      name: "spent",
      type: "number",
      description: "What the order sold, in base units",
    },
    {
      name: "received",
      type: "number",
      description: "What it bought, in base units",
    },
  ],
  completes: "fill",
  events: {
    fill: {
      description:
        "A solver fills it: at its limit, or for --received (a sell) or --spent (a buy)",
      options: ["received", "spent"],
      async run(module: Cow, placed: PlacedOrder, context) {
        const trade = amounts(placed, context.options);
        let over = false;
        const receipts = await context.act(placed.chainId, async () => {
          over = await isOver(await module.getClient(), placed);
          return over ? [] : simCowFill(module, placed, trade);
        });
        if (over) return expire(module, placed, context);
        // What the settlement says it traded, and nothing else, is a fill.
        const done = tradeOf(receipts, placed.uid);
        if (!done)
          throw new ErrorException("the settlement did not trade the order");
        await releaseOrder(module, placed);
        const said = traded(done.sold, done.bought, placed.tokens);
        return {
          detail: said
            ? phrase("Filled: $trade", { trade: said })
            : phrase("Filled"),
          value: [num(done.sold), num(done.bought)],
        };
      },
    },
    expire: {
      description: "Nobody fills it before its deadline, which passes",
      async run(module: Cow, placed: PlacedOrder, context) {
        await context.act(placed.chainId, async () => {
          const { timestamp } = await (await module.getClient()).getBlock();
          const seconds = BigInt(placed.validTo) + 1n - timestamp;
          const pass: TerminalAction = {
            type: "terminal",
            command: "wait",
            args: { seconds: Number(seconds) },
          };
          return seconds > 0n ? [pass] : [];
        });
        return expire(module, placed, context);
      },
    },
    cancel: {
      description: "Its owner cancels it",
      async run(module: Cow, placed: PlacedOrder, context) {
        await giveUp(module, placed, context, "owner");
        return { detail: phrase("Cancelled"), refusal: "Cancelled" };
      },
    },
  },
  reading: (module: Cow, placed: PlacedOrder) =>
    orderReading({
      read: async () => {
        const reading = await readOrder(module, placed);
        if (!["open", "presignaturePending"].includes(reading.status))
          await releaseOrder(module, placed);
        return reading;
      },
      failure: FAILURE[placed.by],
      validTo: placed.validTo,
      order: placed.order,
      tokens: placed.tokens,
    }),
});

const readOrder = (module: Cow, { chainId, uid, by }: PlacedOrder) =>
  fetchCowOrder(chainId, uid, {
    onchain: by === "ethFlow",
    signal: module.context.signal,
  });

export type OrderStatus =
  | "waiting"
  | "open"
  | "filled"
  | "cancelled"
  | "expired";

/** Where an order stands now, and what it traded once it is filled. */
export async function orderSnapshot(
  module: Cow,
  task: TaskReference<PlacedOrder>,
): Promise<[OrderStatus, Num[]]> {
  const placed = task.data;
  checkReal(task);
  if (module.context.simulation) {
    const outcome = simulatedOutcome(task);
    if (outcome)
      return outcome.refusal
        ? [outcome.refusal === "Expired" ? "expired" : "cancelled", []]
        : ["filled", outcome.value as Num[]];
    if (
      (await module.getChainId()) === placed.chainId &&
      (await isOver(await module.getClient(), placed))
    )
      return ["expired", []];
    return [hasStarted(task) ? "open" : "waiting", []];
  }
  const reading = await readOrder(module, placed);
  // An orderbook that contradicts itself says nothing of the order.
  if (!isConsistent(reading, placed.order))
    throw new ErrorException(
      "the orderbook reported inconsistent fill amounts: check the order on CoW Explorer",
    );
  const { status, executedSellAmount, executedBuyAmount } = reading;
  if (status === "fulfilled")
    return ["filled", [num(executedSellAmount), num(executedBuyAmount)]];
  return [status === "presignaturePending" ? "waiting" : status, []];
}
