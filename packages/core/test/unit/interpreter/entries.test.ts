import { describe, expect, it } from "bun:test";
import { getEventListeners } from "node:events";
import type { Action } from "@evmcrispr/sdk";
import type { Entry, Progress, ProgressReporter } from "@evmcrispr/sdk/host";
import { EntryRegistry } from "../../../src/interpreter/entries";
import { EntryLines } from "../../../src/interpreter/entry-lines";
import { OutcomeRegistry } from "../../../src/interpreter/outcomes";

function setup(realRun = true, { realSleep = false } = {}) {
  const outcomes = new OutcomeRegistry();
  const snapshots: Entry[] = [];
  const lines: string[] = [];
  const printed = new EntryLines((line) => lines.push(line));
  const boxes = new EntryRegistry({
    outcomes,
    emit: (s) => {
      snapshots.push(s);
      printed.entry(s);
    },
    sleep: realSleep
      ? undefined
      : (ms, signal) =>
          new Promise((resolve, reject) => {
            const t = setTimeout(resolve, Math.min(ms, 5));
            signal.addEventListener("abort", () => {
              clearTimeout(t);
              reject(new Error("aborted"));
            });
          }),
  });
  const open = (
    o: Parameters<EntryRegistry["open"]>[0] extends infer T
      ? Omit<T & object, "simulated" | "realRun">
      : never,
    simulated = false,
  ) => boxes.open({ ...(o as any), simulated, realRun: () => realRun });
  return { outcomes, boxes, snapshots, lines, open };
}

const tx = (): Action => ({ to: "0x01", data: "0x" });

describe("EntryRegistry", () => {
  it("emits a snapshot and a tagged log line per change", () => {
    const { open, snapshots, lines } = setup();
    const box = open({ title: "CoW TWAP 0x45", detail: "Waiting" });
    box.update({ detail: "1/4 executed", amount: { done: 1, total: 4 } });
    box.done("Finished");
    expect(snapshots.map((s) => [s.state, s.detail])).toEqual([
      ["active", "Waiting"],
      ["active", "1/4 executed"],
      ["done", "Finished"],
    ]);
    expect(snapshots.at(-1)!.history).toEqual(["Waiting", "1/4 executed"]);
    expect(lines).toEqual([
      "CoW TWAP 0x45: Waiting",
      "CoW TWAP 0x45: 1/4 executed",
      "CoW TWAP 0x45: Finished",
    ]);
  });

  it("ignores changes after a box ended", () => {
    const { open, snapshots } = setup();
    const box = open({ title: "T" });
    box.fail("boom");
    box.update({ detail: "late" });
    box.done("late");
    expect(snapshots.at(-1)!.state).toBe("failed");
    expect(snapshots).toHaveLength(2);
  });

  it("runs watch once the followed actions settle, then holds until it returns", async () => {
    const { open, outcomes, boxes } = setup();
    const action = tx();
    const box = open({ title: "T", follows: [action] });
    let seen = "";
    let release!: () => void;
    box.watch(async ({ outcome }) => {
      seen = outcome.kind;
      await new Promise<void>((r) => {
        release = r;
      });
      box.done("ok");
    });
    const waiting = boxes.waitForHolding();
    outcomes.settle(action, { kind: "confirmed" });
    await Bun.sleep(1);
    expect(seen).toBe("confirmed");
    expect(boxes.liveCount()).toBe(1);
    release();
    await waiting;
    expect(boxes.liveCount()).toBe(0);
  });

  it("ends a box failed when its watch throws", async () => {
    const { open, boxes, snapshots } = setup();
    const box = open({ title: "T" });
    box.watch(async () => {
      throw new Error("status API broke");
    });
    await boxes.waitForHolding();
    expect(snapshots.at(-1)).toMatchObject({
      state: "failed",
      detail: "status API broke",
    });
  });

  it("does not hold for simulated boxes or dry runs", async () => {
    const sim = setup();
    sim
      .open({ title: "T", holds: true }, true)
      .watch(() => new Promise(() => {}));
    await sim.boxes.waitForHolding();
    const dry = setup(false);
    dry.open({ title: "T", holds: true });
    await dry.boxes.waitForHolding();
  });

  it("poll retries failing steps with a Reconnecting… detail", async () => {
    const { open, snapshots } = setup();
    const box = open({ title: "T" });
    let calls = 0;
    await box.poll(
      async () => {
        calls++;
        if (calls === 1) throw new Error("RPC down");
        return calls < 3 ? "continue" : "stop";
      },
      { every: 1 },
    );
    expect(calls).toBe(3);
    expect(snapshots.some((s) => s.detail === "Reconnecting…")).toBe(true);
  });

  for (const realSleep of [false, true])
    it(`poll stops promptly on abort (${realSleep ? "default" : "injected"} sleep)`, async () => {
      const { open, boxes, snapshots } = setup(true, { realSleep });
      const box = open({ title: "T", holds: true });
      let polled!: Promise<void>;
      box.watch(() => {
        polled = box.poll(async () => "continue", { every: 60_000 });
        return polled;
      });
      const controller = new AbortController();
      const waiting = boxes.waitForHolding(controller.signal);
      await Bun.sleep(1);
      controller.abort();
      await expect(waiting).rejects.toThrow("Execution cancelled");
      await Promise.race([
        polled,
        Bun.sleep(50).then(() => {
          throw new Error("poll still sleeping");
        }),
      ]);
      expect(snapshots.at(-1)).toMatchObject({
        state: "stopped",
        detail: "Stopped following",
      });
      expect(box.signal.aborted).toBe(true);
    });

  it("default poll sleep does not pile up abort listeners", async () => {
    const { open } = setup(true, { realSleep: true });
    const box = open({ title: "T" });
    let calls = 0;
    await box.poll(async () => (++calls < 50 ? "continue" : "stop"), {
      every: 0,
    });
    expect(calls).toBe(50);
    expect(getEventListeners(box.signal, "abort")).toHaveLength(0);
  });

  it("does not publish or log no-op updates", () => {
    const { open, snapshots, lines } = setup();
    const box = open({ title: "Safe tx", detail: "1/2 confirmations" });
    box.update({ detail: "1/2 confirmations", amount: { done: 1, total: 2 } });
    box.update({ detail: "1/2 confirmations", amount: { done: 1, total: 2 } });
    box.update({});
    expect(snapshots).toHaveLength(2);
    expect(lines).toEqual(["Safe tx: 1/2 confirmations"]);
    box.update({ amount: { done: 1, total: 2 }, links: { safe: "https://x" } });
    box.update({ links: { safe: "https://x" } });
    expect(snapshots).toHaveLength(3);
    expect(lines).toHaveLength(1);
  });

  it("logs a repeated Reconnecting… only once", async () => {
    const { open, lines } = setup();
    const box = open({ title: "T", detail: "Waiting" });
    let calls = 0;
    await box.poll(
      async () => {
        if (++calls < 4) throw new Error("RPC down");
        return "stop";
      },
      { every: 1 },
    );
    expect(lines.filter((l) => l.endsWith("Reconnecting…"))).toHaveLength(1);
  });

  it("does not log the unchanged detail again when a watch ends a live box", async () => {
    const { open, boxes, snapshots, lines } = setup();
    const box = open({ title: "T", detail: "4/4 executed" });
    box.watch(async () => {});
    await boxes.waitForHolding();
    expect(snapshots.at(-1)).toMatchObject({
      state: "done",
      detail: "4/4 executed",
    });
    expect(lines).toEqual(["T: 4/4 executed"]);
  });

  it("parents a following box under its carrier box, even when the carrier appears later", () => {
    const { open, outcomes, snapshots } = setup();
    const inner = tx();
    const child = open({ title: "TWAP", follows: [inner] });
    // By default it shows at once, while the carrier is still live.
    expect(snapshots.at(-1)!.parent).toBeUndefined();
    const parent = open({ title: "Safe tx" });
    outcomes.carry([inner], new Promise(() => {}), parent.id);
    expect(snapshots.filter((s) => s.id === child.id).at(-1)!.parent).toBe(
      parent.id,
    );
  });

  it("showWhenConfirmed shows a following box only once its carrier confirmed", async () => {
    const { open, outcomes, snapshots } = setup();
    const inner = tx();
    const child = open({
      title: "TWAP",
      follows: [inner],
      showWhenConfirmed: true,
    });
    expect(snapshots).toEqual([]);
    const parent = open({ title: "Safe tx" });
    let confirm!: () => void;
    outcomes.carry(
      [inner],
      new Promise((resolve) => {
        confirm = () => resolve({ kind: "confirmed" });
      }),
      parent.id,
    );
    await Bun.sleep(1);
    expect(snapshots.map((s) => s.title)).toEqual(["Safe tx"]);
    confirm();
    await Bun.sleep(1);
    const shown = snapshots.filter((s) => s.id === child.id);
    expect(shown).toHaveLength(1);
    expect(shown[0].parent).toBe(parent.id);
    expect(snapshots.map((s) => s.title)).toEqual(["Safe tx", "TWAP"]);
  });

  it("showWhenConfirmed never shows a box whose carrier did not confirm", async () => {
    const { open, outcomes, snapshots } = setup();
    const inner = tx();
    const child = open({
      title: "TWAP",
      follows: [inner],
      showWhenConfirmed: true,
    });
    child.watch(async () => child.fail("Not registered: rejected"));
    outcomes.settle(inner, { kind: "rejected", reason: "Rejected in wallet" });
    await Bun.sleep(1);
    expect(snapshots).toEqual([]);
  });

  it("endLive closes every live box with the given state", () => {
    const { open, boxes, snapshots } = setup();
    open({ title: "A" });
    open({ title: "B" }, true);
    boxes.endLive("done", (s) =>
      s.simulated ? "Simulation ended" : "Stopped following",
    );
    expect(
      snapshots.slice(-2).map((s) => [s.title, s.state, s.detail]),
    ).toEqual([
      ["A", "done", "Stopped following"],
      ["B", "done", "Simulation ended"],
    ]);
  });
  it("cancel ends a box cancelled with its detail", () => {
    const { open, snapshots } = setup();
    const box = open({ title: "CoW TWAP", detail: "1/4 executed" });
    box.stop("Cancelled on-chain");
    expect(snapshots.at(-1)).toMatchObject({
      state: "stopped",
      detail: "Cancelled on-chain",
      history: ["1/4 executed"],
    });
    expect(box.signal.aborted).toBe(true);
  });

  it("box ids are unique across registries (runs)", () => {
    const a = setup().open({ title: "A" });
    const b = setup().open({ title: "B" });
    expect(a.id).not.toBe(b.id);
  });

  it("cancel while holding stops following, not a bare Cancelled", async () => {
    const { open, boxes, snapshots } = setup();
    open({ title: "Safe tx", holds: true });
    const controller = new AbortController();
    const waiting = boxes.waitForHolding(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow("Execution cancelled");
    expect(snapshots.at(-1)).toMatchObject({
      state: "stopped",
      detail: "Stopped following",
    });
  });

  it("a failed script cancels boxes whose own work already succeeded", async () => {
    const { open, outcomes, boxes, snapshots } = setup();
    const confirmed = tx();
    const pending = tx();
    // Posted and holding without follows (a Safe proposal).
    open({ title: "Proposal", holds: true });
    // Following a confirmed registration, watch running (a TWAP).
    const twap = open({ title: "TWAP", follows: [confirmed] });
    twap.watch(() => new Promise(() => {}));
    // Still waiting for an outcome that never settled.
    const waiting = open({ title: "Waiting", follows: [pending] });
    waiting.watch(async () => {});
    outcomes.settle(confirmed, { kind: "confirmed" });
    await Bun.sleep(1);
    boxes.stopOnFailure("boom");
    const last = (title: string) =>
      snapshots.filter((s) => s.title === title).at(-1);
    expect(last("Proposal")).toMatchObject({
      state: "stopped",
      detail: "Stopped following: the script failed",
    });
    expect(last("TWAP")).toMatchObject({
      state: "stopped",
      detail: "Stopped following: the script failed",
    });
    expect(last("Waiting")).toMatchObject({
      state: "failed",
      detail: "Script stopped: boom",
    });
  });

  it("ends only the live simulated boxes of the simulation that is over", async () => {
    const { open, boxes, snapshots } = setup();
    open({ title: "Real" });
    open({ title: "Around" }, true);
    const end = boxes.simulationBoxes();
    open({ title: "Sim" }, true);
    await end("Simulation ended");
    const last = (title: string) =>
      snapshots.filter((s) => s.title === title).at(-1);
    expect(last("Sim")).toMatchObject({
      state: "done",
      detail: "Simulation ended",
    });
    expect(last("Real")!.state).toBe("active");
    expect(last("Around")!.state).toBe("active");
  });
});

describe("EntryRegistry eta", () => {
  it("publishes eta changes without a log line, and clears it when the box ends", () => {
    const outcomes = new OutcomeRegistry();
    const snapshots: Entry[] = [];
    const lines: string[] = [];
    const printed = new EntryLines((line) => lines.push(line));
    const boxes = new EntryRegistry({
      outcomes,
      emit: (s) => {
        snapshots.push(s);
        printed.entry(s);
      },
    });
    const box = boxes.open({
      title: "T",
      detail: "d",
      simulated: false,
      realRun: () => true,
    });
    const eta = {
      label: "Next part in",
      from: 100,
      until: 160,
      step: 1,
    };
    box.update({ eta });
    box.update({ eta }); // unchanged: not republished
    expect(snapshots.at(-1)!.eta).toEqual(eta);
    expect(snapshots).toHaveLength(2);
    expect(lines).toEqual(["T: d"]);
    box.update({ eta: null });
    expect(snapshots.at(-1)!.eta).toBeUndefined();
    box.update({ eta });
    box.done("Finished");
    expect(snapshots.at(-1)!.state).toBe("done");
    expect(snapshots.at(-1)!.eta).toBeUndefined();
  });
});

describe("EntryRegistry hidden boxes", () => {
  const setup = () => {
    const outcomes = new OutcomeRegistry();
    const snapshots: Entry[] = [];
    const lines: string[] = [];
    const printed = new EntryLines((line) => lines.push(line));
    const boxes = new EntryRegistry({
      outcomes,
      emit: (s) => {
        snapshots.push(s);
        printed.entry(s);
      },
    });
    return { boxes, snapshots, lines };
  };

  it("publishes nothing until revealed, then the box as it is", () => {
    const { boxes, snapshots, lines } = setup();
    const box = boxes.open({
      title: "TWAP",
      detail: "Waiting for execution",
      hidden: true,
      simulated: false,
      realRun: () => true,
    });
    box.update({ detail: "Executed 0/4" });
    expect(snapshots).toEqual([]);
    expect(lines).toEqual([]);
    box.reveal();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      state: "active",
      detail: "Executed 0/4",
    });
    expect(lines).toEqual(["TWAP: Executed 0/4"]);
    box.reveal(); // once only
    expect(snapshots).toHaveLength(1);
  });

  it("never shows a hidden box that ends, and still holds the run until then", async () => {
    const { boxes, snapshots } = setup();
    const box = boxes.open({
      title: "TWAP",
      hidden: true,
      holds: true,
      simulated: false,
      realRun: () => true,
    });
    let released = false;
    const waiting = boxes.waitForHolding().then(() => {
      released = true;
    });
    await Bun.sleep(1);
    expect(released).toBe(false);
    box.fail("Not registered: rejected");
    await waiting;
    expect(snapshots).toEqual([]);
  });
});

describe("EntryRegistry states and steps", () => {
  it("is whole and plain from the start", () => {
    const { open, snapshots } = setup();
    const entry = open({ title: "T", steps: [{ state: "pending" }] });
    expect(snapshots).toEqual([
      {
        id: entry.id,
        title: "T",
        state: "active",
        severity: "info",
        permanent: true,
        steps: [{ state: "pending" }],
        simulated: false,
      },
    ]);
  });

  it("the step it was at ends the way the entry does", () => {
    const steps = [
      { state: "done" },
      { state: "active" },
      { state: "pending" },
    ] as const;
    const ended = (end: "fail" | "stop") => {
      const { open, snapshots } = setup();
      const entry = open({ title: "T", steps: [...steps] });
      entry.update({ eta: { label: "Next", from: 1, until: 2 } });
      entry[end]("over");
      return snapshots.at(-1)!;
    };
    const failed = ended("fail");
    expect(failed.steps!.map((s) => s.state)).toEqual([
      "done",
      "failed",
      "pending",
    ]);
    expect(failed.severity).toBe("error");
    expect(failed.eta).toBeUndefined();
    expect(ended("stop").steps![1].state).toBe("stopped");
  });

  it("a severity is kept to the end, but a failure is an error", () => {
    const { open, snapshots } = setup();
    const well = open({ title: "A" });
    well.update({ severity: "warning" });
    well.done("Proposed");
    expect(snapshots.at(-1)!.severity).toBe("warning");
    const badly = open({ title: "B" });
    badly.update({ severity: "warning" });
    badly.fail("no");
    expect(snapshots.at(-1)!.severity).toBe("error");
  });

  it("null clears an amount and an eta", () => {
    const { open, snapshots } = setup();
    const entry = open({ title: "T" });
    entry.update({ amount: { done: 1, total: 2 } });
    entry.update({ amount: null });
    expect("amount" in snapshots.at(-1)!).toBe(false);
    entry.update({ amount: null });
    expect(snapshots).toHaveLength(3);
  });

  it("a line is an entry that is over, with an id of its own", () => {
    const { boxes, snapshots } = setup();
    boxes.line("a note");
    boxes.line("careful", { severity: "warning", exact: " <b> " });
    boxes.line("no", { severity: "error" });
    expect(snapshots.map(({ id: _, ...entry }) => entry)).toEqual([
      { title: "a note", state: "done", severity: "info", permanent: true },
      {
        title: "careful",
        state: "done",
        severity: "warning",
        permanent: true,
        exact: " <b> ",
      },
      { title: "no", state: "failed", severity: "error", permanent: true },
    ]);
    expect(new Set(snapshots.map((s) => s.id)).size).toBe(3);
    expect(boxes.liveCount()).toBe(0);
  });
});

describe("EntryRegistry: what the calls are busy with", () => {
  const make = () => {
    const entries: Entry[] = [];
    /** What a host shows: the words, or nothing once it is over. */
    const seen: (Progress | null)[] = [];
    const registry = new EntryRegistry({
      outcomes: new OutcomeRegistry(),
      emit: (e) => {
        entries.push(e);
        seen.push(
          e.state === "done"
            ? null
            : ({ text: e.title, ...e.amount } as Progress),
        );
      },
    });
    return { entries, seen, registry };
  };
  const texts = (seen: (Progress | null)[]) => seen.map((p) => p?.text ?? null);

  it("is one transient entry for the whole run", async () => {
    const { entries, registry } = make();
    await registry.during(async (busy) => busy("Compiling"));
    await registry.during(async (busy) => busy("Proving", { done: 1 }));
    expect(new Set(entries.map((e) => e.id)).size).toBe(1);
    expect(entries.map(({ id: _, ...entry }) => entry)).toEqual([
      {
        title: "Compiling",
        state: "active",
        severity: "info",
        permanent: false,
      },
      { title: "Compiling", state: "done", severity: "info", permanent: false },
      {
        title: "Proving",
        state: "active",
        severity: "info",
        permanent: false,
        amount: { done: 1 },
      },
      { title: "Proving", state: "done", severity: "info", permanent: false },
    ]);
    expect(registry.liveCount()).toBe(0);
  });

  it("shows each phase and clears it when the call returns", async () => {
    const { seen, registry } = make();
    const result = await registry.during(async (progress) => {
      progress("Fetching");
      progress("Proving");
      return 7;
    });
    expect(result).toBe(7);
    expect(texts(seen)).toEqual(["Fetching", "Proving", null]);
  });

  it("clears it when the call throws", async () => {
    const { seen, registry } = make();
    const failing = registry.during(async (progress) => {
      progress("Compiling");
      throw new Error("no");
    });
    await expect(failing).rejects.toThrow("no");
    expect(texts(seen)).toEqual(["Compiling", null]);
  });

  it("a call that says nothing shows nothing", async () => {
    const { seen, registry } = make();
    await registry.during(async (progress) => progress(null));
    expect(seen).toEqual([]);
  });

  it("ignores what a call reports after it is over", async () => {
    const { seen, registry } = make();
    let late!: ProgressReporter;
    await registry.during(async (progress) => {
      late = progress;
    });
    late("Still fetching");
    expect(seen).toEqual([]);
  });

  it("shows the call that spoke last, and the other one again after it", async () => {
    const { seen, registry } = make();
    await registry.during(async (outer) => {
      outer("Fetching");
      await registry.during(async (inner) => inner("Compiling"));
      outer("Fetching more");
    });
    expect(texts(seen)).toEqual([
      "Fetching",
      "Compiling",
      "Fetching",
      "Fetching more",
      null,
    ]);
  });

  it("holds back amounts that move fast, and always shows the last", async () => {
    const { seen, registry } = make();
    await registry.during(async (progress) => {
      for (let done = 0; done <= 1000; done++)
        progress("Fetching", { done, total: 1000, unit: "bytes" });
      await Bun.sleep(150);
    });
    expect(seen).toEqual([
      { text: "Fetching", done: 0, total: 1000, unit: "bytes" },
      { text: "Fetching", done: 1000, total: 1000, unit: "bytes" },
      null,
    ]);
  });

  it("says the same thing once", async () => {
    const { seen, registry } = make();
    await registry.during(async (progress) => {
      for (let i = 0; i < 3; i++) progress("Compiling");
    });
    expect(texts(seen)).toEqual(["Compiling", null]);
  });

  it("an amount held back does not come after the end", async () => {
    const { seen, registry } = make();
    await registry.during(async (progress) => {
      progress("Fetching", { done: 0, total: 2 });
      progress("Fetching", { done: 1, total: 2 });
    });
    await Bun.sleep(130);
    expect(seen.at(-1)).toBeNull();
    expect(seen).toHaveLength(2);
  });

  it("closing clears it and stops listening to calls still busy", async () => {
    const { seen, registry } = make();
    let end!: () => void;
    const busy = registry.during(async (progress) => {
      progress("Proving");
      await new Promise<void>((r) => {
        end = r;
      });
      progress("Too late");
    });
    registry.close();
    end();
    await busy;
    expect(texts(seen)).toEqual(["Proving", null]);
  });
});
