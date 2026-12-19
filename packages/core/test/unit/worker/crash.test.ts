import { describe, expect, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";
import type { WalletClient } from "viem";

import { createWorkerEvml } from "../../../src/worker/client";
import type { WorkerLike } from "../../../src/worker/protocol";

const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
const wallet = { account: { address: ACCOUNT } } as unknown as WalletClient;

const liveBox: Entry = {
  id: "box-run-1",
  state: "active",
  title: "Transaction to 0x1111...1111",
  detail: "Waiting for wallet…",
  severity: "info",
  permanent: true,
  steps: [{ state: "active" }],
  simulated: false,
};

const proving: Entry = {
  id: "busy-run",
  state: "active",
  title: "Proving",
  severity: "info",
  permanent: false,
};

/** An in-process worker that opens one live box and proxies one action,
 *  then never answers: the test crashes it or lets the kill grace run. */
function fakeWorker() {
  const listeners: Record<string, ((event: any) => void)[]> = {};
  const emit = (type: string, event: unknown) => {
    for (const l of listeners[type] ?? []) l(event);
  };
  const posted: { kind: string }[] = [];
  let spawned = 0;
  const factory = (): WorkerLike => {
    spawned++;
    setTimeout(() => emit("message", { data: { kind: "ready" } }), 0);
    return {
      postMessage(message: any) {
        posted.push(message);
        const id = message.id;
        if (message.kind === "simulate") {
          emit("message", { data: { kind: "entry", id, entry: proving } });
          emit("message", { data: { kind: "entry", id, entry: liveBox } });
          emit("message", { data: { kind: "output", id, message: "hi" } });
          emit("message", { data: { kind: "result", id, ok: true } });
        }
        if (message.kind !== "interpret") return;
        emit("message", { data: { kind: "entry", id, entry: liveBox } });
        emit("message", {
          data: { kind: "entry", id, entry: proving },
        });
        emit("message", {
          data: {
            kind: "action",
            id,
            actionId: 0,
            action: {
              to: "0x1111111111111111111111111111111111111111",
              data: "0x",
            },
          },
        });
      },
      terminate() {},
      addEventListener(type, listener) {
        (listeners[type] ??= []).push(listener);
      },
    };
  };
  return { factory, emit, posted, spawned: () => spawned };
}

async function start(signal?: AbortSignal) {
  const worker = fakeWorker();
  const snapshots: Entry[] = [];
  const progress: (string | null)[] = [];
  const lines: string[] = [];
  let handlerSignal: AbortSignal | undefined;
  let finishHandler!: () => void;
  let handling!: () => void;
  const reached = new Promise<void>((r) => {
    handling = r;
  });
  const evml = createWorkerEvml(
    worker.factory,
    {
      onEntry: (e) =>
        e.permanent
          ? snapshots.push(e)
          : progress.push(e.state === "active" ? e.title : null),
      onLog: (line) => lines.push(line),
    },
    { killGraceMs: 20 },
  );
  const run = evml.script("exec").execute(wallet, {
    prepareChains: false,
    signal,
    handlers: {
      // A wallet prompt nobody answers until the test says so.
      transaction: (_action, ctx) => {
        handlerSignal = ctx.signal;
        handling();
        return new Promise((resolve) => {
          finishHandler = () => resolve({ status: "success" });
        });
      },
    },
  });
  await reached;
  return {
    worker,
    run,
    snapshots,
    progress,
    lines,
    handlerSignal: () => handlerSignal,
    finishHandler: () => finishHandler(),
  };
}

describe("worker kill and crash", () => {
  it("a crash leaves no progress behind", async () => {
    const { worker, run, progress, finishHandler } = await start();
    expect(progress).toEqual(["Proving"]);
    worker.emit("error", { message: "out of memory" });
    await expect(run).rejects.toThrow("EVML worker crashed");
    expect(progress).toEqual(["Proving", null]);
    finishHandler();
  });

  it("a crash ends the boxes the worker left live and stops pending actions", async () => {
    const { worker, run, snapshots, lines, handlerSignal, finishHandler } =
      await start();
    worker.emit("error", { message: "out of memory" });
    await expect(run).rejects.toThrow("EVML worker crashed: out of memory");
    expect(snapshots.at(-1)).toMatchObject({
      id: liveBox.id,
      state: "stopped",
      detail: "Stopped following: the EVML worker crashed",
      history: ["Waiting for wallet…"],
      steps: [{ state: "stopped" }],
    });
    expect(lines).toEqual([
      `${liveBox.title}: Waiting for wallet…`,
      `${liveBox.title}: Stopped following: the EVML worker crashed`,
    ]);
    // The proxied wallet prompt is told to stop.
    expect(handlerSignal()?.aborted).toBe(true);
    // Answering it later does not respawn a worker for a dead run.
    finishHandler();
    await Bun.sleep(5);
    expect(worker.spawned()).toBe(1);
  });

  it("a kill after the cancel grace ends the live boxes cancelled", async () => {
    const controller = new AbortController();
    const { run, snapshots } = await start(controller.signal);
    controller.abort();
    await expect(run).rejects.toThrow("Execution cancelled");
    expect(snapshots.at(-1)).toMatchObject({
      id: liveBox.id,
      state: "stopped",
      detail: "Stopped following",
    });
  });
});

describe("a simulation in the worker", () => {
  const simulate = async (takesOutput: boolean) => {
    const entries: Entry[] = [];
    const lines: string[] = [];
    const output: string[] = [];
    await createWorkerEvml(fakeWorker().factory, {
      onEntry: (entry) => entries.push(entry),
      onLog: (line) => lines.push(line),
      ...(takesOutput ? { onOutput: (text) => output.push(text) } : {}),
    })
      .script('print "hi"')
      .simulate();
    return { titles: entries.map((e) => e.title), lines, output };
  };
  const { title } = liveBox;
  const waiting = `${title}: Waiting for wallet…`;

  it("reports its entries, the lines of them, and what is printed once", async () => {
    expect(await simulate(true)).toEqual({
      titles: ["Proving", title],
      lines: [waiting],
      output: ["hi"],
    });
    expect(await simulate(false)).toEqual({
      titles: ["Proving", title, "hi"],
      lines: [waiting, "hi"],
      output: [],
    });
  });
});
