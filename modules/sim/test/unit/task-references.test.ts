import "../setup";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { evml } from "@evmcrispr/test-utils/evml";
import { type Address, http, zeroAddress } from "viem";
import { stubNode } from "../fixtures/stub-node";
import { PAID, service, shop } from "../fixtures/test-shop";

// A command gives a task, and the script waits for that one, or says what
// happens to it in a simulation.

const FROM: Address = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const node = stubNode({ [FROM]: { balance: 10n ** 19n } });
afterAll(() => node.stop());
beforeEach(() => {
  service.status.clear();
  service.reads = 0;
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
      "wait for $o -/> Expired",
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
      "wait for $o => [$got] -?/> Expired $expired",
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
    await run("shop:order 1 => [$o]", "wait for $o -/> Expired");
  });

  it("a timeout ends the wait, not the task", async () => {
    setTimeout(() => service.status.set("1", "filled"), 1_300);
    await run(
      "shop:order 1 => [$o]",
      "wait for $o --timeout 1s -/> Timeout",
      "wait for $o => [$got]",
    );
  });

  for (const status of ["dated", "down"] as const)
    it(`times out while the service says ${status}`, async () => {
      service.status.set("1", status);
      await run(
        "shop:order 1 --quiet true => [$o]",
        "wait for $o --timeout 0.1s -/> Timeout",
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
      "wait for $o -/> Expired",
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
