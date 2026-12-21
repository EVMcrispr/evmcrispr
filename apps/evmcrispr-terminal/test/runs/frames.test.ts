import { expect, test } from "bun:test";
import type {
  LocalFrameHost,
  LocalFrameStatus,
} from "@evmcrispr/module-frames";
import type { ModuleAction } from "@evmcrispr/sdk";
import * as frames from "../../src/runs/frames";
import { testBrowser } from "../helpers/app";
import { fakeEvml } from "../helpers/fake-evml";
import { settle } from "../helpers/tabs";

for (const cancel of [true, false])
  test(
    "Frames holds the estimate and approves only the original action once, cancel=" +
      cancel,
    async () => {
      const description = {
        requireReview: true,
        title: "batch",
        detail: "details",
        meta: "cap",
        steps: [],
        notes: [],
      };
      const action = {
        type: "module",
        kind: "erc8286",
        module: "frames",
        chainId: 31337,
        description,
      } as unknown as ModuleAction;
      const approved: unknown[] = [];
      const host = {
        prepare: async () => ({
          description,
          estimate: {
            baseFee: 1n,
            gasPrice: 2n,
            gasUsed: 10n,
            fee: 20n,
            maxCost: 90n,
            execution: "partial",
            frames: [
              { status: "success", rolledBack: true },
              { status: "reverted", rolledBack: false },
            ],
          },
          digest: "0x11",
        }),
        approve: (input: ModuleAction, digest: string) =>
          approved.push([input, digest]),
      } as unknown as LocalFrameHost;
      const evml = fakeEvml([{ action }], async (a) => {
        expect(a).toBe(action);
      });
      const app = testBrowser().tab({
        frames: async () => host,
        evml: () => evml,
        wallet: async () => ({ client: evml.wallet, address: undefined }),
      });
      const id = await app.spaces.create({ text: "print 1", source: "user" });
      app.spaces.show(id);
      const started = await app.runs.start(id, { mode: "real" });
      if (!started.ok) throw Error(started.reason);
      const { runId, ended } = started;
      await settle();
      const shown = app.runs.store.getState()[runId].held!
        .action as ModuleAction;
      expect(shown).not.toBe(action);
      expect(description.notes).toEqual([]);
      const notes = shown.description.notes.join(" ");
      for (const text of [
        "Unsigned rehearsal",
        "20 wei",
        "rolled-back",
        "reverted",
        "0x11",
      ])
        expect(notes).toContain(text);
      app.runs.resume(runId, action);
      app.runs.resume(runId, structuredClone(shown));
      await settle();
      expect(approved).toEqual([]);
      if (cancel) app.runs.cancel(runId);
      app.runs.resume(runId, shown);
      app.runs.resume(runId, shown);
      expect(await ended).toBe(cancel ? "cancelled" : "success");
      expect(approved).toEqual(cancel ? [] : [[action, "0x11"]]);
      expect(evml.attempts).toBe(cancel ? 0 : 1);
    },
  );

test("reload queries only saved receipt context and shows individual rollback outcomes", async () => {
  const context = {
    txHash: "0x1234",
  } as unknown as LocalFrameStatus["context"];
  const accepted: LocalFrameStatus = { context, state: "accepted" };
  const history = frames.frameHistory();
  history.record("one", accepted);
  expect(history.store.getState().one).toEqual([
    "Simulated Frames accepted 0x1234",
  ]);
  history.record("one", { ...accepted, state: "pending" });
  expect(history.store.getState().one).toEqual([
    "Simulated Frames pending 0x1234",
  ]);
  const restored = frames.frameHistory();
  const queried: unknown[] = [];
  await restored.recover("one", async (input) => {
    queried.push(input);
    return {
      ...accepted,
      state: "included",
      frames: [
        { index: 2, outcome: "rolled-back", logs: ["SECRET"] },
        { index: 3, outcome: "reverted" },
      ],
    } as unknown as LocalFrameStatus;
  });
  expect(queried).toEqual([context]);
  expect(restored.store.getState().one).toEqual([
    "Simulated Frames included 0x1234",
    "Frame 3 · rolled-back",
    "Frame 4 · reverted",
  ]);
  expect(JSON.stringify(localStorage)).not.toContain("SECRET");
});

for (const failed of [0, 1])
  test(`reload retains a failed lookup at position ${failed + 1} alongside a pending transaction`, async () => {
    const id = `mixed-${failed}`;
    const history = frames.frameHistory();
    const hashes = ["0x11", "0x22"] as const;
    for (const txHash of hashes)
      history.record(id, {
        state: "accepted",
        context: { txHash } as unknown as LocalFrameStatus["context"],
      });
    const restored = frames.frameHistory();
    await restored.recover(id, async (context) => {
      if ("format" in context || context.txHash === hashes[failed])
        throw Error("SECRET");
      return { context, state: "pending" };
    });
    expect(restored.store.getState()[id]).toEqual(
      failed === 0
        ? [
            "Local Frames status unavailable (transaction 1)",
            "Simulated Frames pending 0x22",
          ]
        : [
            "Simulated Frames pending 0x11",
            "Local Frames status unavailable (transaction 2)",
          ],
    );
  });

test("the Devnet 0 fixture blocks dispatch if the lookup context cannot be saved", () => {
  const storage = globalThis.localStorage;
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      setItem() {
        throw Error("quota");
      },
    },
  });
  try {
    const history = frames.frameHistory();
    const context = {
      format: "devnet0-local",
      chainId: 705632405,
      genesisHash: "0x11",
      txHash: "0x22",
      payer: "0x33",
    } as const;
    expect(() =>
      history.record("full", { context, state: "submitting" }),
    ).toThrow(/save/i);
    expect(history.store.getState().full.join(" ")).toContain("Unable to save");
    expect(() =>
      history.record("accepted", { context, state: "accepted" }),
    ).not.toThrow();
  } finally {
    Object.defineProperty(
      globalThis,
      "localStorage",
      descriptor ?? { configurable: true, value: storage },
    );
  }
});
