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

test("native recovery records public context and displays only the aggregate client receipt", async () => {
  const context = {
    format: "native-local",
    chainId: 31337,
    sessionId: "0xabababab44",
    genesisHash: "0x11",
    txHash: "0x22",
    payer: "0x33",
    revision: 5,
  } as const;
  const history = frames.frameHistory();
  history.record("native", { context, state: "submitting" });
  expect(history.store.getState().native.join(" ")).toContain(
    "Local Frames 0xabababab",
  );
  const receipt = {
    context,
    status: "reverted",
    fee: "12346",
    gasUsed: "6173",
    revision: 6,
  } as const;
  history.record("native", { context, state: "included", receipt });
  expect(JSON.parse(localStorage.getItem("evmcrispr.frames.native")!)).toEqual([
    context,
  ]);
  const restored = frames.frameHistory();
  await restored.recover("native", async (input) => {
    expect(input).toEqual(context);
    return { context, state: "included", receipt };
  });
  const result = restored.store.getState().native.join(" ");
  for (const field of ["0x22", "included", "reverted", "12346 wei", "6173"])
    expect(result).toContain(field);
  expect(result).not.toContain("Frame 1");
});

test("native sessions refuse raw RPC and transaction dispatch before the wallet gate", async () => {
  const { createNativeHost } = await import("@evmcrispr/module-accounts");
  const { padHex } = await import("viem");
  const host = createNativeHost({
    config: {
      format: "native-local",
      rpcUrl: "http://127.0.0.1:9876",
      sessionId: padHex("0x01"),
      deployment: { chainId: 31337, genesisHash: padHex("0x11") },
    },
    token: "SECRET",
  });
  for (const action of [
    { type: "rpc", method: "evm_mine", params: [] } as const,
    { to: padHex("0x12", { size: 20 }), value: 7n },
  ]) {
    const evml = fakeEvml([{ action }], async () => {});
    const app = testBrowser().tab({
      frames: async () => host,
      evml: () => evml,
    });
    const id = await app.spaces.create({ text: "print 1", source: "user" });
    app.spaces.show(id);
    const started = await app.runs.start(id, { mode: "real" });
    if (!started.ok) throw Error(started.reason);
    expect(await started.ended).toBe("error");
    expect(
      app.runs.store.getState()[started.runId].record.errors.join(" "),
    ).toContain("Local Frames accepts only native payments");
    expect(evml.statuses).toEqual([]);
  }
});

test("returning to a session refreshes a pending transaction until it has a receipt", async () => {
  const context = {
    format: "native-local",
    chainId: 31337,
    sessionId: "0xabababab44",
    genesisHash: "0x11",
    txHash: "0x88",
    payer: "0x55",
    revision: 8,
  } as const;
  const history = frames.frameHistory();
  history.record("retry", { context, state: "pending" });
  const receipt = {
    context,
    status: "success",
    fee: "20",
    gasUsed: "10",
    revision: 9,
  } as const;
  const lookup = async () => ({ context, state: "included" as const, receipt });
  await history.recover("retry", lookup);
  expect(history.store.getState().retry.join(" ")).toContain("20 wei");
  const restored = frames.frameHistory();
  await restored.recover("retry", async () => ({ context, state: "pending" }));
  expect(restored.store.getState().retry.join(" ")).toContain("pending");
  await restored.recover("retry", lookup);
  expect(restored.store.getState().retry.join(" ")).toContain("20 wei");
  await restored.recover("retry", async () => ({ context, state: "pending" }));
  expect(restored.store.getState().retry.join(" ")).toContain("20 wei");
});

test("definitive refusal ends submission without a pending lookup after reload", async () => {
  const context = {
    format: "native-local",
    chainId: 31337,
    sessionId: "0xabababab44",
    genesisHash: "0x11",
    txHash: "0x89",
    payer: "0x55",
    revision: 8,
  } as const;
  const history = frames.frameHistory();
  history.record("refused", { context, state: "submitting" });
  history.record("refused", { context, state: "refused" });
  expect(history.store.getState().refused.join(" ")).toContain("refused");
  const restored = frames.frameHistory();
  await restored.recover("refused", async () => ({
    context,
    state: "pending",
  }));
  expect(restored.store.getState().refused).toBeUndefined();
});

test("native review uses checked payments, fixed pricing and a distinct rollback warning", () => {
  const account = "0x1111111111111111111111111111111111111111";
  const to = "0x2222222222222222222222222222222222222222";
  const signer = "0x3333333333333333333333333333333333333333";
  const sessionId = "0xaaaa";
  const intent = {
    account,
    sessionId,
    calls: [{ to, value: "7" }],
    maxFeeWei: "8000000",
  } as const;
  const action: ModuleAction = {
    type: "module",
    module: "accounts",
    kind: "nativeFrames",
    chainId: 31337,
    from: account,
    data: intent,
    description: {
      title: "worker label",
      meta: "",
      detail: "",
      steps: [],
      notes: [],
    },
  };
  const display = frames.frameDisplay(action, {
    intent: { ...intent, calls: [...intent.calls] },
    info: {
      sessionId,
      account,
      profile: "kernel",
      owners: [signer],
      threshold: 1,
      nonce: "3",
      revision: 2,
      balance: "9000000",
      genesisHash: "0x11",
    },
    signers: [signer],
    digest: "0x12",
    txHash: "0x33",
    execution: "reverted",
    priorityFee: "1",
    gasLimits: [
      { execution: "3100", state: "0" },
      { execution: "96900", state: "0" },
      { execution: "1000000", state: "500000" },
    ],
  });
  expect(display.description.title).toContain("Local Frames");
  expect(display.description.steps[0].call).toEqual({
    to,
    value: 7n,
    data: "0x",
  });
  expect(display.description.warning).toMatch(/rollback.*charges gas/i);
  const notes = display.description.notes.join(" ");
  expect(notes).toContain("8000000 wei");
  expect(notes).toMatch(/base fee 1.*priority fee 1 wei\/gas/i);
  expect(notes).toContain(signer);
});
