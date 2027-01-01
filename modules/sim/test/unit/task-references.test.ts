import "../setup";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { evml } from "@evmcrispr/test-utils/evml";
import { type Address, http, zeroAddress } from "viem";
import { stubNode } from "../fixtures/stub-node";
import { PAID, service, shop } from "../fixtures/test-shop";

// A command gives a task, and the script waits for that one, or says what
// happens to it in a simulation.

const HASH = `0x${"12".repeat(32)}`;
const FROM: Address = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const node = stubNode({ [FROM]: { balance: 10n ** 19n } });
afterAll(() => node.stop());
node.answers.eth_getTransactionReceipt = {
  transactionHash: HASH,
  status: "0x1",
  blockNumber: "0x64",
  blockHash: HASH,
  logs: [],
};
beforeEach(() => {
  service.status.clear();
  service.reads = 0;
  service.sent = 0;
});
evml.use(shop as never);

const script = (...lines: string[]) =>
  evml
    .with({ account: FROM, chainId: 100, transports: { 100: http(node.url) } })
    .script(["load shop", ...lines].join("\n"));
const simulate = (...lines: string[]) =>
  script("load sim", ...lines).simulate({ using: "revm" });
const paid = (n: number) =>
  `sim:expect @bool(@balance(${zeroAddress} ${PAID}) == ${n})`;

describe("in a simulation", () => {
  it("nothing happens to a task by itself, and it is left pending", async () => {
    const result = await simulate("shop:order 1 => [$o]", paid(0));
    expect(result.error).toBeUndefined();
    expect(result.pendingTasks).toMatchObject([
      { title: "Order 1", state: "pending", chainId: 100 },
    ]);
  });

  it("`wait for` makes it complete, once, and gives what it got", async () => {
    const result = await simulate(
      "shop:order 1 => [$o]",
      "wait for $o => [$got]",
      "wait for $o => [$again]",
      "sim:expect @bool($got == 7)",
      "sim:expect @bool($again == 7)",
      paid(7),
    );
    expect(result.error).toBeUndefined();
    expect(result.pendingTasks).toEqual([]);
  });

  it("`sim:trigger` says how, and leaves it pending when it is not over", async () => {
    const result = await simulate(
      "shop:order 1 => [$o]",
      "sim:trigger $o look",
      paid(0),
      "sim:trigger $o fill --received 9",
      paid(9),
      "wait for $o => [$got]",
      "sim:expect @bool($got == 9)",
      paid(9),
    );
    expect(result.error).toBeUndefined();
  });

  it("is its plain value, and a copy is the same task", async () => {
    const result = await simulate(
      "shop:order 42 => [$o]",
      "sim:expect @bool($o == 42)",
      "set $copy $o",
      "set $number @num($o + 0)",
      "sim:expect @bool($number == 42)",
      "sim:expect @bool(@shop:limit($copy) == 7)",
      "wait for $copy",
      paid(7),
    );
    expect(result.error).toBeUndefined();
  });

  it("a fork inside has its own outcome, and the order stays open outside", async () => {
    const result = await simulate(
      "shop:order 1 => [$o]",
      "sim:fork (",
      "sim:trigger $o fill --received 9",
      paid(9),
      ")",
      "sim:fork (",
      "sim:trigger $o expire",
      "wait for $o =!> Expired",
      paid(0),
      ")",
      paid(0),
      "wait for $o",
      paid(7),
    );
    expect(result.error).toBeUndefined();
  });

  it("a failed event leaves it open", async () => {
    const result = await simulate(
      "shop:order 1 => [$o]",
      "sim:trigger $o fill --received 3",
    );
    expect(result.error).toBeDefined();
    expect(result.pendingTasks).toHaveLength(1);
  });

  it("what it gave before is not read after it is refused", async () => {
    const lines = (last: string) => [
      "set $got 1",
      "shop:order 1 => [$o]",
      "sim:trigger $o expire",
      "wait for $o => [$got] =?!> Expired $expired",
      last,
    ];
    const handled = await simulate(...lines("sim:expect $expired"));
    expect(handled.error).toBeUndefined();
    const stale = await simulate(...lines("print $got"));
    expect(String(stale.error)).toContain("$got not defined");
  });

  for (const [what, lines, said] of [
    ["a number", ["wait for 42"], "needs a task"],
    ["a task as a duration", ["shop:order 1 => [$o]", "wait $o"], "wait for $"],
    [
      "an event the task does not have",
      ["shop:order 1 => [$o]", "sim:trigger $o explode"],
      "fill, look, expire",
    ],
    [
      "an option the event does not take",
      ["shop:order 1 => [$o]", "sim:trigger $o fill --spent 3"],
      "--spent",
    ],
    [
      "an event of a task that is over",
      ["shop:order 1 => [$o]", "wait for $o", "sim:trigger $o fill"],
      "over",
    ],
    [
      "a task that nothing started",
      ["shop:order 1 --unsent true => [$o]", "wait for $o"],
      "not started",
    ],
    ["a command that gives nothing", ["print 1 => [$a]"], "gives nothing"],
    [
      "more names than a command gives",
      ["shop:order 1 => [$a $b]"],
      "gives 1 value",
    ],
    ["`=>` after a duration", ["wait 1s => [$a]"], "gives nothing"],
  ] as [string, string[], string][])
    it(`refuses ${what}`, async () => {
      const result = await simulate(...lines);
      expect(String(result.error)).toContain(said);
    });
});

describe("a command that waits, in a simulation", () => {
  it("goes on once its task ended well, in its own box", async () => {
    const result = await simulate(
      "shop:buy 1 => [$o $got]",
      "sim:expect @bool($got == 7)",
      paid(7),
      "wait for $o",
      paid(7),
    );
    expect(result.error).toBeUndefined();
    expect(result.pendingTasks).toEqual([]);
  });

  it("goes on at once when it is told to", async () => {
    const result = await simulate(
      "shop:buy 1 --async true => [$o]",
      paid(0),
      "sim:trigger $o expire",
      "wait for $o =!> Expired",
    );
    expect(result.error).toBeUndefined();
  });

  it("names what it gives only when it waits for it, and says so before it does anything", async () => {
    const result = await simulate("shop:buy 1 --async true => [$o $got]");
    expect(String(result.error)).toContain("wait for $");
    expect(service.sent).toBe(0);
  });

  it("waits in the blocks that run line by line", async () => {
    const result = await simulate(
      "if true (\n  shop:buy 1\n)",
      "def twice = (\n  shop:buy 2\n  shop:buy 3\n)",
      "twice",
      paid(21),
    );
    expect(result.error).toBeUndefined();
  });

  it("is refused in a batch, unless it does not wait", async () => {
    const refused = await simulate("batch (\n  shop:buy 1\n)");
    expect(String(refused.error)).toContain("--async true");
    expect(service.sent).toBe(0);
    const taken = await simulate(
      "batch (\n  shop:buy 1 --async true => [$o]\n)",
      paid(0),
      "wait for $o",
      paid(7),
    );
    expect(taken.error).toBeUndefined();
  });
});

describe("`wait for` several, in a simulation", () => {
  const two = ["shop:order 1 => [$a]", "shop:order 2 => [$b]"];

  it("ends them all, and gives a list each", async () => {
    const result = await simulate(
      ...two,
      "sim:trigger $b fill --received 9",
      "wait for $a $b => [[$x] [$y]]",
      "sim:expect @bool($x == 7)",
      "sim:expect @bool($y == 9)",
      paid(16),
    );
    expect(result.error).toBeUndefined();
    expect(result.pendingTasks).toEqual([]);
  });

  it("stops at the one that failed, and says which", async () => {
    const result = await simulate(
      ...two,
      "sim:trigger $b expire",
      "wait for $a $b",
    );
    expect(String(result.error)).toContain("Order 2");
  });

  it("refuses what is no task among them", async () => {
    const result = await simulate(...two, "wait for $a 3");
    expect(String(result.error)).toContain("needs a task");
  });
});

describe("in a run", () => {
  const run = async (...lines: string[]) => {
    const boxes = new Map<string, { title: string; state: string }>();
    const result = await evml
      .with({
        account: FROM,
        chainId: 100,
        transports: { 100: http(node.url) },
        onEntry: (entry) => boxes.set(entry.id, entry),
      })
      .script(["load shop", ...lines].join("\n"))
      .execute({
        account: { address: FROM, type: "json-rpc" },
        getChainId: async () => 100,
        sendTransaction: async () => HASH,
        writeContract: async () => HASH,
      } as never);
    return { result, boxes: [...boxes.values()] };
  };

  it("`wait for` follows the one that is followed already, in its box", async () => {
    setTimeout(() => service.status.set("1", "filled"), 40);
    const { boxes } = await run(
      "shop:order 1 => [$o]",
      "wait for $o => [$got]",
      "wait for $o",
      "if @bool($got != 7) (\n  exit\n)",
      "shop:order 2 --quiet true",
    );
    expect(boxes.filter((box) => box.title === "Order 1")).toHaveLength(1);
    expect(boxes.some((box) => box.title === "Order 2")).toBe(true);
  });

  it("follows one that nobody does, in a box of its own", async () => {
    setTimeout(() => service.status.set("1", "filled"), 40);
    const { boxes } = await run(
      "shop:order 1 --quiet true => [$o]",
      "wait for $o",
      "wait for $o",
    );
    expect(boxes.filter((box) => box.title === "Order 1")).toHaveLength(2);
  });

  it("stops the script when it fails, unless the refusal is captured", async () => {
    setTimeout(() => service.status.set("1", "expired"), 30);
    await expect(run("shop:order 1 => [$o]", "wait for $o")).rejects.toThrow(
      "Expired without a fill",
    );
    await run("shop:order 1 => [$o]", "wait for $o =!> Expired");
  });

  it("a timeout ends the wait, not the task", async () => {
    setTimeout(() => service.status.set("1", "filled"), 1_300);
    await run(
      "shop:order 1 => [$o]",
      "wait for $o --timeout 1s =!> Timeout",
      "wait for $o => [$got]",
    );
  });

  it("a command waits for its own task, in one box", async () => {
    setTimeout(() => service.status.set("1", "filled"), 60);
    const { boxes } = await run(
      "shop:buy 1 => [$o $got]",
      "if @bool($got != 7) (\n  print $undefined\n)",
    );
    expect(boxes.filter((box) => box.title === "Buy 1")).toMatchObject([
      { state: "done" },
    ]);
  });

  it("its failure is that of the line, which can capture it", async () => {
    service.status.set("1", "expired");
    await expect(run("shop:buy 1", "shop:buy 2")).rejects.toThrow(
      "Expired without a fill",
    );
    expect(service.sent).toBe(1);
    service.status.set("3", "filled");
    await run(
      "shop:buy 1 => [$o $got] =?!> Expired $expired",
      "if @bool($expired == false) (\n  print $undefined\n)",
      "shop:buy 3 =?!> Expired $expired",
      "if $expired (\n  print $undefined\n)",
    );
    await expect(run("shop:buy 3 =!> Expired")).rejects.toThrow(
      "expected the line to refuse",
    );
  });

  it("does not wait when it is told not to, nor when it is only prepared", async () => {
    await script("shop:buy 1").interpret();
    await expect(script("shop:buy 1 => [$o $got]").interpret()).rejects.toThrow(
      "when the script runs",
    );
    setTimeout(() => service.status.set("2", "filled"), 60);
    await run("shop:buy 2 --async true => [$o]", "wait for $o");
  });

  it("waits for several, each in its own box, at once", async () => {
    setTimeout(() => service.status.set("2", "filled"), 30);
    setTimeout(() => service.status.set("1", "filled"), 80);
    const { boxes } = await run(
      "shop:order 1 => [$a]",
      "shop:order 2 --quiet true => [$b]",
      "wait for $a $b => [[$x] [$y]]",
      "if @bool(@num($x + $y) != 14) (\n  print $undefined\n)",
    );
    expect(boxes.filter((box) => box.state === "done")).toHaveLength(3);
  });

  it("stops at the first that fails, while the others are open", async () => {
    setTimeout(() => service.status.set("2", "expired"), 30);
    await expect(
      run(
        "shop:order 1 --quiet true => [$a]",
        "shop:order 2 --quiet true => [$b]",
        "wait for $a $b",
      ),
    ).rejects.toThrow("Order 2");
  });

  for (const lines of [
    ["shop:buy 1 --signed true"],
    ["shop:order 1 => [$o]", "wait for $o"],
  ])
    it(`reads a new block after ${lines.at(-1)}`, async () => {
      setTimeout(() => {
        node.head.number = "0x65";
        service.status.set("1", "filled");
      }, 40);
      try {
        await run(
          "set [$before] @block()",
          ...lines,
          "set [$after] @block()",
          "if @bool($after == $before) (\n  print $undefined\n)",
        );
      } finally {
        delete node.head.number;
      }
    });

  it("does not show as failed what it no longer waits for", async () => {
    const two = [
      "shop:order 1 --quiet true => [$a]",
      "shop:order 2 --quiet true => [$b]",
    ];
    for (const [status, line] of [
      ["expired", "wait for $a $b =!> Expired"],
      ["filled", "wait for $a $b --timeout 0.1s =!> Timeout"],
    ] as const) {
      service.status.clear();
      setTimeout(() => service.status.set("2", status), 30);
      const { boxes } = await run(...two, line);
      const first = boxes.findLast((box) => box.title === "Order 1");
      expect(JSON.stringify(first)).not.toContain("Order 2");
      if (status === "expired") expect(first?.state).toBe("stopped");
    }
  });

  it("says that what it sent is not known to be confirmed", async () => {
    await expect(
      script("shop:buy 1").interpret({
        onAction: async () => undefined,
      } as never),
    ).rejects.toThrow("--async true");
  });

  it("takes a required refusal only from its task", async () => {
    // Its transaction failed, so nobody knows how the order would end.
    const receipt = node.answers.eth_getTransactionReceipt as object;
    node.answers.eth_getTransactionReceipt = { ...receipt, status: "0x0" };
    try {
      await expect(
        run("shop:buy 1 =!> Expired -?!> $reverted"),
      ).rejects.toThrow("expected the line to refuse");
      await run("shop:buy 1 =?!> Expired $expired -?!> $reverted");
    } finally {
      node.answers.eth_getTransactionReceipt = receipt;
    }
    for (const arrow of ["=!> Expired", "=?!> Expired $e"]) {
      service.sent = 0;
      await expect(
        run(`shop:buy 1 --signed true --async true ${arrow}`),
      ).rejects.toThrow("wait for $order");
      expect(service.sent).toBe(0);
    }
    await expect(script("shop:buy 1 =!> Expired").interpret()).rejects.toThrow(
      "when the script runs",
    );
  });

  it("a timeout is of all of them", async () => {
    service.status.set("1", "filled");
    await run(
      "shop:order 1 => [$a]",
      "shop:order 2 --quiet true => [$b]",
      "wait for $a $b --timeout 0.1s =!> Timeout",
    );
  });

  for (const status of ["dated", "down"] as const)
    it(`times out while the service says ${status}`, async () => {
      service.status.set("1", status);
      await run(
        "shop:order 1 --quiet true => [$o]",
        "wait for $o --timeout 0.1s =!> Timeout",
      );
    });

  it("does not take for done what only ends its box, as it is too far", async () => {
    service.status.set("1", "far");
    await expect(run("shop:order 1 => [$o]", "wait for $o")).rejects.toThrow(
      "In a week",
    );
  });

  it("reads again after a stage that the script goes on from", async () => {
    service.status.set("1", "ready");
    setTimeout(() => service.status.set("1", "filled"), 300);
    await run(
      "shop:order 1 => [$o]",
      "wait for $o => [$first]",
      "if @bool($first != 1) (\n  exit\n)",
      "wait 0.5s",
      "wait for $o => [$second]",
      "if @bool($second != 7) (\n  print $undefined\n)",
    );
  });

  it("refuses a task of a simulation that is over", async () => {
    await expect(
      run(
        "load sim",
        "sim:fork --using revm (",
        "shop:order 1 => [$o]",
        ")",
        "wait for $o --timeout 1s",
      ),
    ).rejects.toThrow("only in a simulation");
  });

  it("a simulation after it has it as it is, and changes nothing of it", async () => {
    setTimeout(() => service.status.set("1", "filled"), 1_500);
    await run(
      "load sim",
      "shop:order 1 => [$o]",
      "sim:fork --using revm (",
      "sim:trigger $o expire",
      "wait for $o =!> Expired",
      ")",
      "wait for $o => [$got]",
      "sim:fork --using revm (",
      "wait for $o => [$same]",
      "sim:expect @bool($same == 7)",
      paid(0),
      ")",
    );
  });

  it("is refused where nothing is sent", async () => {
    await expect(
      script("shop:order 1 => [$o]", "wait for $o").interpret(),
    ).rejects.toThrow("when the script runs");
  });
});
