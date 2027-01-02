import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import "../../setup.js";

import {
  type Action,
  type ActionOutcome,
  type CommandReport,
  phrase,
  type Reading,
  type Stage,
  stageTiming,
} from "@evmcrispr/sdk";
import { progressOf } from "@evmcrispr/test-utils/evml";
import { MINED, runTasks, tx } from "./tasks";

const every = stageTiming.every;
beforeEach(() => {
  stageTiming.every = 1;
});
afterEach(() => {
  stageTiming.every = every;
});

const now = () => Math.floor(Date.now() / 1000);

/** A reading that gives each stage in turn, and the last one from then on. */
const stages = <R>(...items: (Stage<R> | Error)[]) => {
  let reads = 0;
  const reading: Reading<R> = {
    read: () => async () => {
      const stage = items[Math.min(reads++, items.length - 1)];
      if (stage instanceof Error) throw stage;
      return stage;
    },
  };
  return { reading, reads: () => reads };
};

const bridge = (
  report: CommandReport,
  reading: Reading<any>,
  steps: number | string[] = 2,
) =>
  report
    .task("Bridge")
    .send("send", tx(), { noun: "transfer" })
    .wait(steps, reading);

describe("A task that waits", () => {
  it("rejects a second wait before submitting the transfer", async () => {
    const { reading, reads } = stages({ over: 1, end: "done" });
    const sent: Action[] = [];
    const { done } = runTasks(
      {
        go: async ({ report }) => bridge(report, reading).wait(1, reading),
      },
      "stub:go",
      {
        send: async (action) => {
          sent.push(action);
          throw new Error("unexpected wallet request");
        },
      },
    );
    await expect(done).rejects.toThrow("a task waits once");
    expect(sent).toEqual([]);
    expect(reads()).toBe(0);
  });

  it("goes on after its transactions, and holds the run but not the script", async () => {
    const { reading } = stages(
      { over: 0, detail: "On its way" },
      { over: 1, detail: "On its way" },
      { over: 1, detail: "Almost" },
      { over: 2, detail: "Arrived", end: "done" },
    );
    const order: string[] = [];
    const { done, entries, details, last } = runTasks(
      {
        go: async ({ report }) =>
          bridge(report, {
            read: (receipt, client) => {
              expect(receipt).toEqual(MINED);
              const next = reading.read(receipt, client);
              return async () => {
                const stage = await next();
                order.push(stage.detail);
                return stage;
              };
            },
          }),
        next: async () => {
          order.push("next line");
        },
      },
      "stub:go\nstub:next",
    );
    await done;
    expect(order.indexOf("next line")).toBeLessThan(order.indexOf("Arrived"));
    expect(new Set(entries.map((e) => e.id)).size).toBe(1);
    expect(details()[0]).toBe("Waiting for wallet…");
    expect(progressOf(entries[0])).toEqual([0, 3]);
    const almost = entries.find((e) => e.detail === "Almost")!;
    expect(almost.steps).toEqual([
      { state: "done" },
      { state: "done" },
      { state: "active" },
    ]);
    expect(last()).toMatchObject({ state: "done", detail: "Arrived" });
    expect(progressOf(last()!)).toEqual([3, 3]);
  });

  it("is not shown while a batch carries it, unless it asks for it", async () => {
    const batched = (showWhenConfirmed?: boolean) => {
      const { reading } = stages({ detail: "Filled", end: "done" });
      return runTasks(
        {
          go: async ({ report }) => {
            const task = report
              .task("Order", { showWhenConfirmed })
              .send("sign", tx())
              .wait(1, reading);
            task.note("Waiting for its owner to pre-sign it");
            return task;
          },
        },
        "batch (\n  stub:go\n)",
      );
    };
    const hidden = batched();
    await hidden.done;
    const ids = new Set(hidden.entries.map((e) => e.id));
    expect(ids.size).toBe(2);
    expect(hidden.entries.at(-1)).toMatchObject({ detail: "Filled" });
    expect(
      hidden.entries.findIndex((e) => e.id === hidden.last()!.id),
    ).toBeGreaterThan(1);

    const shown = batched(false);
    await shown.done;
    expect(shown.entries[0]).toMatchObject({
      title: "Order",
      state: "active",
      detail: "Waiting for its owner to pre-sign it",
    });
  });

  it("counts about the time it takes from its first reading", async () => {
    const before = now();
    const { reading } = stages(
      { detail: "On its way", eta: 300 },
      { detail: "Still", eta: 300 },
      { detail: "Arrived", end: "done" },
    );
    const { done, entries, last } = runTasks(
      { go: async ({ report }) => bridge(report, reading) },
      "stub:go",
    );
    await done;
    const [first, second] = ["On its way", "Still"].map(
      (detail) => entries.find((e) => e.detail === detail)!.eta!,
    );
    expect(first).toMatchObject({
      label: "About",
      due: "Taking longer than usual",
      step: 1,
    });
    expect(first.until - first.from).toBe(300);
    expect(first.from).toBeGreaterThanOrEqual(before);
    expect(second).toEqual(first);
    expect(last()!.eta).toBeUndefined();
  });

  it("ends with the date of what is too far, when it is said to", async () => {
    const until = now() + 86_400;
    const dated = stages({
      detail: "Voting",
      eta: { label: "Voting ends in", until, dated: "Voting ends" },
    });
    const { done, last } = runTasks(
      { go: async ({ report }) => bridge(report, dated.reading) },
      "stub:go",
    );
    await done;
    expect(last()!.state).toBe("done");
    expect(last()!.detail).toMatch(/^Voting\. Voting ends \d+ \w{3} \d{4}, /);

    const open = stages(
      { detail: "Open", eta: { label: "Expires in", until } },
      { detail: "Filled", end: "done" },
    );
    const order = runTasks(
      { go: async ({ report }) => bridge(report, open.reading) },
      "stub:go",
    );
    await order.done;
    expect(order.last()!.detail).toBe("Filled");
  });

  it("says its warning before a batch or a simulation sends it", async () => {
    const go = (script: string) =>
      runTasks(
        {
          go: async ({ report }) => {
            const { reading } = stages({ detail: "Arrived", end: "done" });
            const task = bridge(report, reading, 1);
            task.warn("The fee is high");
            return task;
          },
        },
        script,
      );
    for (const script of [
      "batch (\n  stub:go\n)",
      "stub:fork (\n  stub:go\n)",
    ]) {
      const { done, all } = go(script);
      await done;
      expect(all[0]).toMatchObject({
        title: "Bridge: The fee is high",
        severity: "warning",
      });
    }
  });

  it("says what came of transactions that did not confirm", async () => {
    const queue = async () => ({ status: "queued", reason: "Queued" });
    const plain = runTasks(
      { go: async ({ report }) => bridge(report, stages().reading) },
      "stub:go",
      { send: queue },
    );
    await plain.done;
    expect(plain.last()).toMatchObject({ state: "done", detail: "Queued" });

    const { reading } = stages({ detail: "Filled", end: "done" });
    const kinds: string[] = [];
    const followed = runTasks(
      {
        go: async ({ report }) =>
          bridge(report, {
            ...reading,
            unconfirmed: ({ kind }) => {
              kinds.push(kind);
              return "follow";
            },
          }),
      },
      "stub:go",
      { send: queue },
    );
    await followed.done;
    expect(kinds).toEqual(["unknown"]);
    expect(followed.last()!.detail).toBe("Filled");
    // What was only queued is not done.
    expect(followed.last()!.steps![0].state).not.toBe("done");

    const prepared = runTasks(
      {
        go: async ({ report }) =>
          report
            .task("Order", { showWhenConfirmed: false })
            .send("sign", tx())
            .wait(1, { ...reading, unconfirmed: () => phrase("Prepared") }),
      },
      "stub:go",
      { send: null },
    );
    await prepared.done;
    expect(prepared.last()).toMatchObject({
      state: "done",
      detail: "Prepared",
    });
  });

  it("reads nothing in a simulation", async () => {
    const { reading, reads } = stages({ detail: "Filled", end: "done" });
    const only = runTasks(
      { go: async ({ report }) => bridge(report, reading) },
      "stub:fork (\n  stub:go\n)",
    );
    await only.done;
    expect(only.entries).toEqual([]);

    const said = runTasks(
      {
        go: async ({ report }) =>
          bridge(report, {
            ...reading,
            simulated: () => phrase("Filled at its limit (simulated)"),
          }),
      },
      "stub:fork (\n  stub:go\n)",
    );
    await said.done;
    expect(said.last()).toMatchObject({
      state: "done",
      simulated: true,
      detail: "Filled at its limit (simulated)",
    });
    expect(reads()).toBe(0);
  });

  it("stops when the script fails after it", async () => {
    const { reading } = stages({ detail: "On its way" });
    const { done, last } = runTasks(
      {
        go: async ({ report }) => bridge(report, reading),
        break: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          throw new Error("no more");
        },
      },
      "stub:go\nstub:break",
    );
    await expect(done).rejects.toThrow("no more");
    expect(last("Bridge")).toMatchObject({
      state: "stopped",
      detail: "Stopped following: the script failed",
    });
  });

  it("without transactions, waits at once", async () => {
    const { reading } = stages({ detail: "Executed", end: "done" });
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Propose");
          await task.work("post", async () => {}, { uncounted: true });
          return task.wait(1, reading);
        },
      },
      "stub:go",
    );
    await done;
    expect(last()).toMatchObject({ state: "done", detail: "Executed" });
    expect(last()!.steps).toBeUndefined();
  });

  it("shows how much of what it needs it has", async () => {
    const { reading } = stages(
      { detail: "1/2 confirmations", amount: [1, 2] },
      { detail: "Executed", end: "done" },
    );
    const { done, entries } = runTasks(
      { go: async ({ report }) => bridge(report, reading, 1) },
      "stub:go",
    );
    await done;
    expect(entries.find((e) => e.detail === "1/2 confirmations")).toMatchObject(
      { amount: { done: 1, total: 2 } },
    );
  });

  it("believes at once a failure that is certain", async () => {
    const readsOf = async (sure?: boolean) => {
      const { reading, reads } = stages({
        detail: "Expired",
        end: "failed",
        sure,
      });
      const { done, last } = runTasks(
        { go: async ({ report }) => bridge(report, reading) },
        "stub:go",
      );
      await done;
      expect(last()).toMatchObject({ state: "failed", detail: "Expired" });
      return reads();
    };
    expect(await readsOf(true)).toBe(1);
    expect(await readsOf()).toBe(2);
  });

  it("says that it could never be read", async () => {
    const { reading } = stages(new Error("no such view"));
    const { done, last } = runTasks(
      {
        go: async ({ report }) =>
          bridge(report, { ...reading, unread: "Sent" }),
      },
      "stub:go",
    );
    await done;
    expect(last()).toMatchObject({ state: "done", detail: "Sent" });
  });
});

describe("What a reading says", () => {
  it("is shown as text, cleaned where someone else wrote it", async () => {
    const symbol = "[USDC](https://evil.example)";
    const { done, last } = runTasks(
      {
        go: async ({ report }) =>
          bridge(report, {
            read: () => async () => ({
              over: 2,
              detail: phrase("Received 5 $symbol", { symbol }),
              end: "done",
            }),
          }),
      },
      "stub:go",
    );
    await done;
    expect(last()).toMatchObject({
      state: "done",
      detail: "Received 5 USDC(https:/evil.example)",
    });
  });
});

describe("What a task carries", () => {
  /** `stub:wrap` carries its block; `stub:inner` tells how its own action,
   *  in that block, ended. */
  const carrying = (
    end: (
      task: ReturnType<CommandReport["task"]>,
      inner: Action[],
    ) => ReturnType<CommandReport["task"]>,
    onOutcome: (outcome: ActionOutcome) => void = () => {},
  ) =>
    runTasks(
      {
        wrap: async ({ report, interpreters }, _, block) => {
          const inner = (await interpreters.interpretNode(block!)) as Action[];
          return end(report.task("Wrap"), inner);
        },
        inner: async ({ report }) => {
          const action = tx("0x02");
          const entry = report.entry({
            title: "Inner",
            follows: [action],
          });
          entry.watch(async ({ outcome }) => {
            onOutcome(outcome);
            entry.done(outcome.kind);
          });
          return [action];
        },
      },
      "stub:wrap (\n  stub:inner\n)",
    );

  it("ends when a stage says so, before the wait does", async () => {
    let settledAt = "";
    const { reading } = stages(
      {
        over: 0,
        detail: "Put to a vote",
        outcome: { kind: "not-sent", reason: "Put to a vote" },
      },
      { over: 0, detail: "Voting" },
      { over: 1, detail: "Passed", end: "done" },
    );
    const run = carrying(
      (task, inner) => task.send("forward", tx()).wait(1, reading).carry(inner),
      (outcome) => {
        settledAt = `${outcome.kind} ${run.last("Wrap")!.state}`;
      },
    );
    await run.done;
    expect(settledAt).toBe("not-sent active");
    expect(run.last("Wrap")).toMatchObject({ detail: "Passed" });
  });

  it("ends as the wait does", async () => {
    const executed = carrying((task, inner) =>
      task
        .send("propose", tx())
        .wait(1, stages({ detail: "Executed", end: "done" }).reading)
        .carry(inner),
    );
    await executed.done;
    expect(executed.last("Inner")!.detail).toBe("confirmed");
    expect(executed.last("Inner")!.parent).toBe(executed.last("Wrap")!.id);

    const failed = carrying((task, inner) =>
      task
        .send("propose", tx())
        .wait(1, stages({ detail: "Defeated", end: "failed" }).reading)
        .carry(inner),
    );
    await failed.done;
    expect(failed.last("Inner")!.detail).toBe("failed");
  });

  it("is not known, when the wait ends before it is over", async () => {
    const ended = async (reading: Reading<any>) => {
      const outcomes: ActionOutcome[] = [];
      const { done, last } = carrying(
        (task, inner) =>
          task.send("propose", tx()).wait(1, reading).carry(inner),
        (outcome) => outcomes.push(outcome),
      );
      await done;
      expect(last("Wrap")!.state).toBe("done");
      return outcomes;
    };
    const far = stages({
      detail: "Voting",
      eta: { label: "Ends in", until: now() + 86_400, dated: "Voting ends" },
    });
    expect(await ended(far.reading)).toMatchObject([{ kind: "unknown" }]);
    const broken = stages(new Error("no such view"));
    expect(
      await ended({ ...broken.reading, unread: "Sent to the DAO" }),
    ).toEqual([{ kind: "unknown", reason: "Sent to the DAO" }]);
  });

  it("ends as its receipt says, before anything is read", async () => {
    let told!: () => void;
    const before = new Promise<void>((resolve) => {
      told = resolve;
    });
    const outcomes: ActionOutcome[] = [];
    const { done } = carrying(
      (task, inner) =>
        task
          .send("forward", tx())
          .wait(1, {
            carried: (receipt) => {
              expect(receipt).toEqual(MINED);
              return { kind: "not-sent", reason: "Put to a vote" };
            },
            // A reading that cannot be had until what it carries is told.
            read: () => async () => {
              await Promise.race([
                before,
                new Promise((_, reject) =>
                  setTimeout(() => reject(new Error("not told")), 500),
                ),
              ]);
              throw new Error("no such view");
            },
            unread: "Put to a vote. The app does not say where it stands",
          })
          .carry(inner),
      (outcome) => {
        outcomes.push(outcome);
        told();
      },
    );
    await done;
    expect(outcomes).toEqual([{ kind: "not-sent", reason: "Put to a vote" }]);
  });

  it("was not made, when it was only proposed", async () => {
    const outcomes: ActionOutcome[] = [];
    const { done } = carrying(
      (task, inner) =>
        task.send("propose", tx()).carry(inner, "Proposed, not executed"),
      (outcome) => outcomes.push(outcome),
    );
    await done;
    expect(outcomes).toEqual([
      { kind: "not-sent", reason: "Proposed, not executed" },
    ]);
  });
});

describe("A task that waits before it goes on", () => {
  it("gives the value of the last stage, then sends", async () => {
    const { reading } = stages<string>(
      { detail: "Proving", eta: 30 },
      { detail: "Ready", end: "done", value: "0x1234" },
    );
    const { done, sent, entries, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report
            .task("Claim")
            .plan([
              { title: "send", done: true },
              { title: "prove" },
              { title: "claim" },
            ]);
          const data = await task.until(1, reading);
          return task.send("claim", tx(data as `0x${string}`));
        },
      },
      "stub:go",
    );
    await done;
    expect(sent).toMatchObject([{ data: "0x1234" }]);
    expect(entries[0]).toMatchObject({
      detail: "Proving",
      steps: [{ state: "done" }, { state: "active" }, { state: "pending" }],
      eta: { step: 1 },
    });
    expect(new Set(entries.map((e) => e.id)).size).toBe(1);
    expect(progressOf(last()!)).toEqual([3, 3]);
  });

  it("shows nothing when there is nothing to wait for", async () => {
    const { done, entries } = runTasks(
      {
        go: async ({ report }) => {
          const ready = stages({ detail: "Ready", end: "done", value: 5 });
          expect(await report.task("Claim").until(1, ready.reading)).toBe(5);
        },
      },
      "stub:go",
    );
    await done;
    expect(entries).toEqual([]);
  });

  it("throws why it failed, or when it would be", async () => {
    const until = (...items: Stage[]) =>
      runTasks(
        {
          go: async ({ report }) => {
            await report.task("Claim").until(1, stages(...items).reading);
          },
        },
        "stub:go",
      );
    const failed = until(
      { detail: "Proving" },
      { detail: "Already claimed", end: "failed" },
    );
    await expect(failed.done).rejects.toThrow("Already claimed");
    expect(failed.last()).toMatchObject({
      state: "failed",
      detail: "Already claimed",
    });

    const outside = until(
      { detail: "Proving" },
      { detail: "Bad [link](https://x.example)", end: "failed" },
    );
    await expect(outside.done).rejects.toThrow("Bad [link]");
    expect(outside.last()!.detail).not.toContain("[link](https://x.example)");

    const far = until({
      detail: "Proven",
      eta: { label: "Opens in", until: now() + 86_400, dated: "It opens" },
    });
    await expect(far.done).rejects.toThrow(/Proven\. It opens \d+ \w{3} /);
    expect(far.entries).toEqual([]);
  });

  it("stops at once when the run is cancelled, and sends nothing", async () => {
    const controller = new AbortController();
    stageTiming.every = 60_000;
    const { done, sent, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Claim");
          setTimeout(() => controller.abort(), 10);
          await task.until(1, stages({ detail: "Proving" }).reading);
          return task.send("claim", tx());
        },
      },
      "stub:go",
      { signal: controller.signal },
    );
    const started = Date.now();
    await expect(done).rejects.toThrow("Execution cancelled");
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(sent).toEqual([]);
    expect(last()).toMatchObject({ state: "stopped", detail: "Cancelled" });
  });
});
