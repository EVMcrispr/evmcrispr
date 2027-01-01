import type { CommandImportMap, Module, TaskReference } from "@evmcrispr/sdk";
import {
  addNative,
  defineCommand,
  defineHelper,
  defineModule,
  defineTaskKind,
  Num,
  openTask,
  phrase,
  reference,
} from "@evmcrispr/sdk";
import { type Address, zeroAddress } from "viem";

/** Who a filled order pays: how often it was paid tells how often it was
 *  filled. */
export const PAID: Address = "0x3333333333333333333333333333333333333333";

/** What the shop's own service says of each order, outside a simulation. */
export const service = {
  status: new Map<
    string,
    "open" | "filled" | "expired" | "ready" | "far" | "dated" | "down"
  >(),
  reads: 0,
  /** How many were bought, simulated or not. */
  sent: 0,
  every: 5,
};

interface Order {
  id: string;
  limit: bigint;
}

const order = defineTaskKind({
  id: "shop:order",
  noun: "order",
  outputs: [{ name: "received", description: "What it got" }],
  completes: "fill",
  events: {
    fill: {
      description: "A solver fills it",
      options: ["received"],
      async run(_module, { limit }: Order, { options, act }) {
        const received =
          options.received === undefined
            ? limit
            : Num(options.received).toBigInt();
        await act(100, async () => [
          addNative(PAID, received),
          ...(received < limit ? [{ to: zeroAddress, value: 10n ** 30n }] : []),
        ]);
        return { detail: phrase("Filled"), value: [Num(received)] };
      },
    },
    look: {
      description: "Somebody looks at it",
      run: async () => undefined,
    },
    expire: {
      description: "Nobody fills it in time",
      run: async () => ({
        detail: phrase("Expired without a fill"),
        refusal: "Expired",
      }),
    },
  },
  reading: (_module, { id, limit }: Order) => ({
    every: service.every,
    read: () => async () => {
      service.reads++;
      const status = service.status.get(id);
      if (status === "filled")
        return { detail: phrase("Filled"), end: "done", value: [Num(limit)] };
      if (status === "expired")
        return {
          detail: phrase("Expired without a fill"),
          end: "failed",
          sure: true,
          refusal: "Expired",
        };
      // The next step is the script's, and there is another after it.
      if (status === "ready")
        return {
          detail: phrase("Ready"),
          end: "done",
          next: "yours",
          value: [Num(1)],
        };
      if (status === "far")
        return { detail: phrase("In a week"), end: "done", next: "later" };
      if (status === "dated")
        return {
          detail: phrase("Open"),
          eta: { label: "Closes in", until: Date.now() / 1000 + 900 },
        };
      if (status === "down") throw new Error("the service is down");
      return { detail: phrase("Open") };
    },
  }),
});

const place = defineCommand({
  name: "order",
  description: "Places an order.",
  batchable: false,
  outputs: [{ name: "order", type: "task", description: "The order" }],
  args: [{ name: "id", type: "number", description: "Its number" }],
  opts: [
    { name: "quiet", type: "bool", description: "Nobody follows it" },
    { name: "unsent", type: "bool", description: "It is only prepared" },
  ],
  async run(module: Module, { id }, { opts, output, report }) {
    const placed = reference(module, order, {
      id: String(id),
      title: phrase("Order $id", { id: String(id) }),
      chainId: 100,
      data: { id: String(id), limit: 7n },
      value: Num(id),
    });
    output("order", placed);
    if (!opts.unsent) openTask(placed);
    const task = report.task(phrase("Order $id", { id: String(id) }));
    await task.work("post it", async () => {});
    if (opts.quiet) return;
    return task.wait(1, {
      ...placed.reading(),
      simulated: () => phrase("Placed"),
      of: placed,
    });
  },
});

/** Sends a transaction, and then waits for its order unless it is told not
 *  to. */
const buy = defineCommand({
  name: "buy",
  description: "Buys.",
  waits: "until it is filled",
  errors: { Expired: { description: "Nobody filled it" } },
  outputs: [
    { name: "order", type: "task", description: "The order" },
    { name: "received", waited: true, description: "What it got" },
  ],
  args: [{ name: "id", type: "number", description: "Its number" }],
  opts: [
    { name: "async", type: "bool", description: "Go on at once" },
    { name: "signed", type: "bool", description: "With nothing to send" },
  ],
  async run(module: Module, { id }, { opts, waits, output, report }) {
    const placed: TaskReference = reference(module, order, {
      id: String(id),
      title: phrase("Buy $id", { id: String(id) }),
      chainId: 100,
      data: { id: String(id), limit: 7n },
      value: Num(id),
      started: () => openTask(placed),
    });
    output("order", placed);
    service.sent++;
    const task = report.task(phrase("Buy $id", { id: String(id) }));
    if (opts.signed) {
      openTask(placed);
      await task.work("post it", async () => {});
    } else task.send("send it", { to: zeroAddress, data: "0x" });
    return task.wait(1, {
      ...placed.reading(),
      simulated: () => phrase("Placed"),
      of: placed,
      holds: waits,
    });
  },
});

const same = defineHelper({
  name: "limit",
  description: "The limit of an order.",
  returnType: "number",
  args: [{ name: "order", type: "task", description: "The order" }],
  async run(_module, { order: given }) {
    return Num((given.data as Order).limit);
  },
});

const commands: CommandImportMap = {
  order: {
    load: async () => ({ default: place }),
    description: "Places an order.",
  },
  buy: { load: async () => ({ default: buy }), description: "Buys." },
};

export const shop = {
  name: "shop",
  load: async () => ({
    default: defineModule({
      name: "shop",
      commands,
      helpers: {
        limit: {
          load: async () => ({ default: same }),
          description: "The limit of an order.",
          returnType: "number",
          hasArgs: true,
        },
      } as never,
    }),
  }),
};
