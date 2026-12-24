import { describe, expect, it } from "bun:test";
import "../../setup.js";

import type {
  Action,
  BatchedAction,
  BlockExpressionNode,
} from "@evmcrispr/sdk";
import {
  defineCommand,
  defineModule,
  ExitSignal,
  passOn,
  RevertError,
  words,
} from "@evmcrispr/sdk";
import type { ActionReport, Entry } from "@evmcrispr/sdk/host";
import { boxListener, progressOf } from "@evmcrispr/test-utils/evml";
import { custom } from "viem";
import { createEvml } from "../../../src/evml/tag";
import { Interpreter } from "../../../src/interpreter/Interpreter";

const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
const EXEC = `exec 0x4f4F9b8D5B4d0Dc10506e5551B0513B61fD59e75 "transfer(address,uint256)" ${ACCOUNT} 1`;
const CALL = "Call transfer on 0x4f4F9b8D5B4d0Dc10506e5551B0513B61fD59e75";
// The receipt a host-reported hash resolves to (`eth_getTransactionReceipt`).
let minedStatus: "0x1" | "0x0" = "0x1";
const fakeTransport = custom({
  request: async ({ method, params }: { method: string; params?: any }) => {
    if (method === "eth_chainId") return "0x1";
    if (method === "eth_blockNumber") return "0x9";
    if (method === "eth_getTransactionReceipt")
      return {
        transactionHash: params[0],
        blockNumber: "0x9",
        blockHash: `0x${"cd".repeat(32)}`,
        transactionIndex: "0x0",
        from: ACCOUNT,
        to: ACCOUNT,
        cumulativeGasUsed: "0x1",
        gasUsed: "0x1",
        effectiveGasPrice: "0x1",
        contractAddress: null,
        logs: [],
        logsBloom: `0x${"00".repeat(256)}`,
        status: minedStatus,
        type: "0x2",
      };
    throw new Error(`unexpected RPC call: ${method}`);
  },
});

// `stub:follow` returns one transaction and opens a box following it; the
// watch ends the box with the outcome kind, or waits for `release`.
let release: (() => void) | undefined;
const follow = defineCommand({
  name: "follow",
  description: "opens a box following its own action",
  args: [{ name: "hold", type: "bool", description: "hold until released" }],
  async run(_module, { hold }, { report }) {
    const action: Action = {
      to: "0x4f4F9b8D5B4d0Dc10506e5551B0513B61fD59e75",
      data: "0x",
    };
    const box = report.entry({
      title: "Follow",
      detail: "Waiting",
      follows: [action],
    });
    box.watch(async ({ outcome }) => {
      if (hold)
        await new Promise<void>((r) => {
          release = r;
        });
      box.done(outcome.kind);
    });
    return passOn([action]);
  },
});
// `stub:wrap` collects its block and reports the block's outcome as
// that of its own wait (like a Safe proposal): confirmed 30ms later.
const wrap = defineCommand({
  name: "wrap",
  description: "carries its block through a promise",
  args: [{ name: "block", type: "block", description: "block" }],
  async run(_module, { block }, { interpreters, report }) {
    const inner = (await interpreters.interpretNode(
      block as BlockExpressionNode,
    )) as Action[];
    return report
      .task("Wrap")
      .carry(inner)
      .wait(1, {
        read: () => async () => {
          await new Promise((r) => setTimeout(r, 30));
          return { over: 1, detail: "Carried", end: "done" };
        },
      });
  },
});
// `stub:fork` interprets its block as a simulation, the way sim:fork does.
const fork = defineCommand({
  name: "fork",
  description: "simulates its block",
  args: [{ name: "block", type: "block", description: "block" }],
  async run(module, { block }, { interpreters }) {
    try {
      await interpreters.interpretNode(block as BlockExpressionNode, {
        actionCallback: async () => ({ status: "success", blockNumber: 1n }),
        simulation: true,
      });
    } finally {
      await module.context.endSimulatedBoxes?.("Simulation ended");
    }
  },
});
// `stub:raw` returns `rawAction` as is (its chain and sender kept).
let rawAction: Action = { to: ACCOUNT, data: "0x" };
const raw = defineCommand({
  name: "raw",
  description: "returns a prepared action",
  args: [],
  async run() {
    return passOn([{ ...rawAction }]);
  },
});
// `stub:pair` approves and swaps, named as one command.
const pair = defineCommand({
  name: "pair",
  description: "two named actions",
  args: [],
  async run(_module, _args, { report }) {
    return report
      .task("Swap 100 USDC → WETH")
      .send(
        "approve 100 USDC",
        { to: ACCOUNT, data: "0x01" },
        { noun: "approval", leaves: "The allowance stays" },
      )
      .send("swap", { to: ACCOUNT, data: "0x02" }, { noun: "swap" });
  },
});
// `stub:single` sends one named action whose words cannot be read.
const single = defineCommand({
  name: "single",
  description: "one named action",
  args: [],
  async run(_module, _args, { report }) {
    const unread = async () => {
      throw new Error("no symbol");
    };
    return report
      .task(words`Sell ${words.token(unread)}`)
      .send("swap", { to: ACCOUNT, data: "0x" }, { noun: "swap" });
  },
});
// `stub:travel` sends two actions in a box of its own, which it ends itself
// once what it sent arrives.
const travel = defineCommand({
  name: "travel",
  description: "a box that goes on after its transactions",
  args: [],
  async run(_module, _args, { report }) {
    const actions: Action[] = [
      { to: ACCOUNT, data: "0x01" },
      { to: ACCOUNT, data: "0x02" },
    ];
    return report
      .task("Bridge 1 ETH")
      .send("send", actions, { noun: "transfer" })
      .wait(1, {
        every: 1,
        read: () => {
          let readings = 0;
          return async () =>
            readings++
              ? { over: 1, detail: "Arrived", end: "done" }
              : { over: 0, detail: "On its way" };
        },
      });
  },
});
// `stub:create` sends a transaction it waits for, in its own box and words.
const create = defineCommand({
  name: "create",
  description: "a transaction in the command's box",
  args: [],
  async run(_module, _args, { report }) {
    const task = report.task("Install");
    await task.ask(
      "deploy CreateX",
      { to: ACCOUNT, data: "0x" },
      {
        say: (status) => words`CreateX: ${status}`,
        failed: (reason) => `CreateX was not deployed: ${reason}`,
      },
    );
    task.done("Deployed");
  },
});
// `stub:ask` asks the wallet to sign in its own box, and ends it.
const ask = defineCommand({
  name: "ask",
  description: "a signature in the command's box",
  args: [],
  async run(_module, _args, { report }) {
    const task = report.task("Sign");
    const signature = await task.ask("sign", {
      type: "wallet",
      method: "personal_sign",
      params: [],
    });
    task.done(words`Signed ${signature}`);
  },
});
const Stub = defineModule({
  name: "stub",
  commands: {
    create: { load: async () => ({ default: create }), description: "create" },
    ask: { load: async () => ({ default: ask }), description: "ask" },
    travel: { load: async () => ({ default: travel }), description: "travel" },
    pair: { load: async () => ({ default: pair }), description: "pair" },
    single: { load: async () => ({ default: single }), description: "single" },
    raw: { load: async () => ({ default: raw }), description: "raw" },
    follow: { load: async () => ({ default: follow }), description: "follow" },
    wrap: { load: async () => ({ default: wrap }), description: "wrap" },
    fork: { load: async () => ({ default: fork }), description: "fork" },
  },
});
const evml = createEvml({ account: ACCOUNT, transports: { 1: fakeTransport } });
evml.use(Stub);

function run(
  script: string,
  callback?: (a: Action, report?: ActionReport) => Promise<unknown>,
  signal?: AbortSignal,
  follow = true,
) {
  const snapshots: Entry[] = [];
  const lines: string[] = [];
  const interpreter = new Interpreter(evml.registry, {
    ...evml.config,
    follow,
    onEntry: boxListener((s) => snapshots.push(s)),
    onLog: (line) => lines.push(line),
  });
  const done = interpreter.interpret(script, callback, { signal });
  return { interpreter, done, snapshots, lines };
}

const last = (snapshots: Entry[], title: string) =>
  snapshots.filter((s) => s.title === title).at(-1);

describe("Interpreter - status boxes", () => {
  it("follows a sent action and nests it under the transaction box", async () => {
    const { done, snapshots } = run(
      "load stub\nstub:follow false",
      async () => ({ status: "success", blockNumber: 7n }),
    );
    await done;
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(last(snapshots, tx.title)).toMatchObject({
      state: "done",
      detail: "Confirmed in block 7",
    });
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "confirmed",
      parent: tx.id,
    });
  });

  it("links actions collected in a block to the block's own action", async () => {
    const { interpreter, done } = run(`batch (\n  ${EXEC}\n)`, async () => ({
      status: "success",
    }));
    const [batched] = (await done) as BatchedAction[];
    expect(await interpreter.outcomeOf([batched.actions[0]])).toMatchObject({
      kind: "confirmed",
    });
  });

  it("block commands that re-return their actions do not self-carry", async () => {
    const { interpreter, done } = run(`if true (\n  ${EXEC}\n)`, async () => ({
      status: "success",
    }));
    const [action] = await done;
    expect(await interpreter.outcomeOf([action])).toMatchObject({
      kind: "confirmed",
    });
  });

  it("marks a wallet rejection on the transaction box and the dependent box", async () => {
    const rejected = Object.assign(new Error("User rejected the request."), {
      name: "UserRejectedRequestError",
    });
    const { done, snapshots } = run(
      "load stub\nstub:follow false",
      async () => {
        throw rejected;
      },
    );
    await expect(done).rejects.toThrow();
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "rejected",
    });
    expect(
      snapshots.find(
        (s) => s.title.startsWith("Transaction to ") && s.state === "failed",
      )!.detail,
    ).toBe("Rejected in wallet");
  });

  it("a held action's box says where it stands and stays live", async () => {
    let release!: () => void;
    let held!: () => void;
    const holding = new Promise<void>((r) => {
      held = r;
    });
    const { done, snapshots } = run(EXEC, (_action, report) => {
      report?.status?.("paused");
      report?.status?.("declined");
      report?.status?.("waiting");
      held();
      return new Promise((resolve) => {
        release = () => resolve({ status: "success", blockNumber: 1n });
      });
    });
    await holding;
    expect(snapshots.map((s) => s.detail)).toEqual([
      "Waiting for wallet…",
      "Paused",
      "Declined in wallet",
      "Waiting for wallet…",
    ]);
    expect(snapshots.every((s) => s.state === "active")).toBe(true);
    release();
    await done;
    expect(snapshots.at(-1)!.state).toBe("done");
  });

  it("keeps the run open until a holding box ends", async () => {
    release = undefined;
    const { done, snapshots } = run(
      "load stub\nstub:follow true",
      async () => ({ status: "success" }),
    );
    let finished = false;
    done.then(() => {
      finished = true;
    });
    await Bun.sleep(20);
    expect(finished).toBe(false);
    release!();
    await done;
    expect(last(snapshots, "Follow")!.state).toBe("done");
  });

  it("cancel while the script runs ends live boxes and rejects", async () => {
    const controller = new AbortController();
    const { done, snapshots } = run(
      "load stub\nstub:follow true\nwait 60",
      async (action) => {
        if ("type" in action && action.type === "terminal")
          return new Promise(() => {});
        return { status: "success" };
      },
      controller.signal,
    );
    await Bun.sleep(20);
    controller.abort();
    await expect(done).rejects.toThrow("Execution cancelled");
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "stopped",
      detail: "Stopped following",
    });
    release?.();
  });

  it("a failing later line ends live boxes", async () => {
    const { done, snapshots } = run(
      `load stub\nstub:follow true\nexec 0xnotanaddress "f()"`,
      async () => ({ status: "success" }),
    );
    await expect(done).rejects.toThrow();
    // Its registration confirmed and its watch runs: the thing it follows
    // still exists, so the box only stops following.
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "stopped",
      detail: "Stopped following: the script failed",
    });
    release?.();
  });

  it("a failing later line fails boxes still waiting for their outcome", async () => {
    const { done, snapshots } = run(
      `load stub\nstub:wrap (\n  stub:follow false\n)\nexec 0xnotanaddress "f()"`,
      async () => ({ status: "success" }),
    );
    await expect(done).rejects.toThrow();
    expect(last(snapshots, "Follow")!.state).toBe("failed");
    expect(last(snapshots, "Follow")!.detail).toStartWith("Script stopped:");
  });

  it("dry run settles not-sent and does not wait", async () => {
    const { done, snapshots } = run("load stub\nstub:follow false");
    await done;
    await Bun.sleep(1);
    expect(snapshots.some((s) => s.title.startsWith("Transaction to "))).toBe(
      false,
    );
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "not-sent",
    });
  });

  it("a box inside batch follows the batch's send", async () => {
    const { done, snapshots } = run(
      "load stub\nbatch (\n  stub:follow false\n)",
      async () => ({ status: "success", blockNumber: 7n }),
    );
    await done;
    const batch = snapshots.find((s) => s.title.startsWith("Batch of "))!;
    expect(last(snapshots, batch.title)).toMatchObject({
      state: "done",
      detail: "Confirmed in block 7",
    });
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "confirmed",
      parent: batch.id,
    });
  });

  it("a box inside a carrying block follows the carried outcome", async () => {
    const { done, snapshots } = run(
      "load stub\nstub:wrap (\n  stub:follow false\n)",
      async () => ({ status: "success" }),
    );
    await done;
    const wrapBox = last(snapshots, "Wrap")!;
    expect(wrapBox).toMatchObject({ state: "done", detail: "Carried" });
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "confirmed",
      parent: wrapBox.id,
    });
  });

  it("exit is a clean stop: the run still waits for holding boxes", async () => {
    release = undefined;
    const { done, snapshots } = run(
      "load stub\nstub:follow true\nexit",
      async () => ({ status: "success" }),
    );
    let settled = false;
    const outcome = done.then(
      () => undefined,
      (err) => err,
    );
    outcome.then(() => {
      settled = true;
    });
    await Bun.sleep(20);
    expect(settled).toBe(false);
    release!();
    expect(await outcome).toBeInstanceOf(ExitSignal);
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "confirmed",
    });
  });

  it("marks an on-chain revert as Reverted", async () => {
    const { done, snapshots } = run(
      "load stub\nstub:follow false",
      async () => {
        throw new RevertError("Transaction reverted on-chain: 0xabc (details)");
      },
    );
    await expect(done).rejects.toThrow();
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(last(snapshots, tx.title)).toMatchObject({
      state: "failed",
      detail: "Reverted",
    });
    expect(last(snapshots, "Follow")).toMatchObject({ detail: "reverted" });
  });

  it("simulated boxes never hold and end with the simulation", async () => {
    release = undefined;
    const { done, snapshots, lines } = run(
      "load stub\nstub:fork (\n  stub:follow true\n)",
      async () => ({ status: "success" }),
    );
    await done;
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "Simulation ended",
      simulated: true,
    });
    // Simulated sends open no transaction box and log no lines: simulation
    // output (CLI, MCP) is unchanged.
    expect(snapshots.some((s) => s.title.startsWith("Transaction to "))).toBe(
      false,
    );
    expect(lines.some((l) => l.startsWith("Transaction to "))).toBe(false);
    release?.();
  });

  it("simulated boxes end when their simulation block ends", async () => {
    release = undefined;
    let atNextLine: Entry | undefined;
    const snapshots: Entry[] = [];
    const interpreter = new Interpreter(evml.registry, {
      ...evml.config,
      onEntry: boxListener((s) => snapshots.push(s)),
      onLine: (line) => {
        // The `print` line, the last one: the fork has returned.
        if (line !== null) atNextLine = last(snapshots, "Follow");
      },
    });
    await interpreter.interpret(
      'load stub\nstub:fork (\n  stub:follow true\n)\nprint "after"',
      async () => ({ status: "success" }),
    );
    expect(atNextLine).toMatchObject({
      state: "done",
      detail: "Simulation ended",
    });
    release?.();
  });

  it("follow: false does not wait and stops following", async () => {
    release = undefined;
    const { done, snapshots } = run(
      "load stub\nstub:follow true",
      async () => ({ status: "success" }),
      undefined,
      false,
    );
    await done;
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "done",
      detail: "Stopped following",
    });
    release?.();
  });

  it("a box gives its lines", async () => {
    const { done, lines } = run("load stub\nstub:follow false", async () => ({
      status: "success",
    }));
    await done;
    expect(lines).toContain("Follow: confirmed");
  });

  it("says in the command's box where its wallet request stands", async () => {
    const { done, snapshots } = run(
      "load stub\nstub:ask",
      async (_action, report) => {
        report?.status?.("declined");
        report?.status?.("waiting");
        return "0x51";
      },
    );
    await done;
    expect(snapshots.map((s) => [s.title, s.state, s.detail])).toEqual([
      ["Sign", "active", "Waiting for wallet…"],
      ["Sign", "active", "Declined in wallet"],
      ["Sign", "active", "Waiting for wallet…"],
      ["Sign", "done", "Signed 0x51"],
    ]);
  });

  it("says in the command's words where a transaction it waits for stands", async () => {
    const hash = `0x${"ab".repeat(32)}` as const;
    const { done, snapshots } = run(
      "load stub\nstub:create",
      async (_action, report) => {
        report?.sent(hash);
        return { status: "success", blockNumber: 1n };
      },
    );
    await done;
    expect(snapshots.map((s) => [s.title, s.state, s.detail])).toEqual([
      ["Install", "active", "CreateX: Waiting for wallet…"],
      [
        "Install",
        "active",
        `CreateX: Sent [${hash}](https://etherscan.io/tx/${hash})`,
      ],
      ["Install", "done", "Deployed"],
    ]);

    const reverted = run("load stub\nstub:create", async (_action, report) => {
      report?.sent(hash);
      return { status: "reverted" };
    });
    await expect(reverted.done).rejects.toThrow();
    expect(last(reverted.snapshots, "Install")).toMatchObject({
      state: "failed",
      detail: "CreateX was not deployed: Reverted",
      links: { Transaction: `https://etherscan.io/tx/${hash}` },
    });
  });

  it("a wait counts down in a box of its own", async () => {
    const { done, snapshots } = run("wait 90", async () => undefined);
    await done;
    expect(snapshots.at(-1)).toMatchObject({
      title: "Wait 1m 30s",
      state: "done",
      detail: "Waited",
      steps: [{ state: "done" }],
    });
    expect(progressOf(snapshots.at(-1)!)).toEqual([1, 1]);
    const counting = snapshots.find((s) => s.eta)!;
    expect(counting.detail).toBe("Before the next action");
    expect(counting.eta).toMatchObject({
      label: "Goes on in",
      step: 0,
    });
    expect(counting.eta!.until - counting.eta!.from).toBe(90);
  });

  it("ends the command's box when its wallet request is rejected or cancelled", async () => {
    const rejected = run("load stub\nstub:ask", async () => {
      throw Object.assign(new Error("User rejected"), { code: 4001 });
    });
    await expect(rejected.done).rejects.toThrow("User rejected");
    expect(last(rejected.snapshots, "Sign")).toMatchObject({
      state: "failed",
      detail: "Rejected in wallet",
    });

    const controller = new AbortController();
    const cancelled = run(
      "load stub\nstub:ask",
      () => {
        queueMicrotask(() => controller.abort());
        return new Promise(() => {});
      },
      controller.signal,
    );
    await expect(cancelled.done).rejects.toThrow("Execution cancelled");
    expect(last(cancelled.snapshots, "Sign")).toMatchObject({
      state: "stopped",
      detail: "Cancelled",
    });
  });

  it("cancel while a send is pending ends its transaction box cancelled", async () => {
    const controller = new AbortController();
    let sending!: () => void;
    const started = new Promise<void>((r) => {
      sending = r;
    });
    const { done, snapshots } = run(
      "load stub\nstub:follow false",
      () => {
        sending();
        return new Promise(() => {});
      },
      controller.signal,
    );
    await started;
    controller.abort();
    await expect(done).rejects.toThrow("Execution cancelled");
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(last(snapshots, tx.title)).toMatchObject({
      state: "stopped",
      detail: "Cancelled",
    });
    // The box following the cancelled send ends cancelled too, not with
    // the watch's reading of a failed outcome.
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "stopped",
      detail: "Stopped following",
    });
  });

  it("cancel after the send was reported does not claim it was not sent", async () => {
    const controller = new AbortController();
    let sending!: () => void;
    const started = new Promise<void>((r) => {
      sending = r;
    });
    let sentAction!: Action;
    const { interpreter, done, snapshots } = run(
      "load stub\nstub:follow false",
      (action, report) => {
        sentAction = action;
        report?.sent(`0x${"ab".repeat(32)}`);
        sending();
        return new Promise(() => {});
      },
      controller.signal,
    );
    await started;
    controller.abort();
    await expect(done).rejects.toThrow("Execution cancelled");
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    const final = last(snapshots, tx.title)!;
    expect(final).toMatchObject({
      state: "stopped",
      detail: "Sent; stopped waiting for the receipt",
    });
    expect(final.links?.Transaction).toContain("ab".repeat(32));
    expect(await interpreter.outcomeOf([sentAction])).toEqual({
      kind: "unknown",
      reason: "Sent; outcome unknown",
    });
    expect(last(snapshots, "Follow")).toMatchObject({
      state: "stopped",
      detail: "Stopped following",
    });
  });

  it("links the sent hash on the explorer of the action's own chain", async () => {
    rawAction = { to: ACCOUNT, data: "0x", chainId: 10 };
    const hash = `0x${"ab".repeat(32)}` as const;
    const { done, snapshots } = run(
      "load stub\nstub:raw",
      async (_action, report) => {
        report?.sent(hash);
        return { status: "success" };
      },
    );
    await done;
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(last(snapshots, tx.title)!.links?.Transaction).toBe(
      `https://optimistic.etherscan.io/tx/${hash}`,
    );
  });

  it("says whose signature an other-signer send waits for", async () => {
    rawAction = {
      to: ACCOUNT,
      data: "0x",
      from: "0x1111111111111111111111111111111111111111",
    };
    const { done, snapshots } = run("load stub\nstub:raw", async () => ({
      status: "success",
    }));
    await done;
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(tx.detail).toBe(
      "Waiting for 0x1111111111111111111111111111111111111111",
    );
  });
  it("a host send with no receipt is not counted as confirmed", async () => {
    const { done, snapshots } = run(
      "load stub\nstub:follow false",
      async () => undefined,
    );
    // Nothing follows a send whose outcome is unknown: the run ends.
    await done;
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(last(snapshots, tx.title)).toMatchObject({
      state: "done",
      detail: "Sent; outcome unknown",
    });
    // Sent, so not `not-sent`: its outcome is unknown.
    expect(last(snapshots, "Follow")).toMatchObject({ detail: "unknown" });
  });

  it("fetches the receipt when the host returns a bare hash", async () => {
    minedStatus = "0x1";
    rawAction = { to: ACCOUNT, data: "0x" };
    const { interpreter, done, snapshots } = run(
      "load stub\nstub:raw",
      async () => `0x${"ab".repeat(32)}`,
    );
    const [action] = await done;
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(last(snapshots, tx.title)).toMatchObject({
      state: "done",
      detail: "Confirmed in block 9",
    });
    expect((await interpreter.outcomeOf([action])).kind).toBe("confirmed");
  });

  it("a host that queues the send (a Safe App) ends the box as queued", async () => {
    const { interpreter, done, snapshots } = run(
      "load stub\nstub:follow false",
      async () => ({
        status: "queued",
        reason: "Queued in the Safe as 0xabc",
      }),
    );
    const [action] = await done;
    const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
    expect(last(snapshots, tx.title)).toMatchObject({
      state: "done",
      detail: "Queued in the Safe as 0xabc",
    });
    expect(await interpreter.outcomeOf([action])).toMatchObject({
      kind: "unknown",
      reason: "Queued in the Safe as 0xabc",
    });
  });

  it("a module action's result is judged when it says how the send ended", async () => {
    for (const [result, state, detail, kind] of [
      [
        { status: "queued", reason: "Admitted; this devnet never mines" },
        "done",
        "Admitted; this devnet never mines",
        "unknown",
      ],
      [{ status: "reverted" }, "failed", "Reverted", "reverted"],
      [
        { status: "success", blockNumber: 3n },
        "done",
        "Confirmed in block 3",
        "confirmed",
      ],
      // A module action that sends no transaction: done when it returns.
      [{ ok: true }, "done", "Confirmed", "confirmed"],
    ] as const) {
      rawAction = {
        type: "module",
        module: "stub",
        kind: "own",
        chainId: 1,
        from: ACCOUNT,
        data: {},
        description: {
          title: "Own action",
          detail: "",
          meta: "",
          steps: [],
          notes: [],
        },
      } as Action;
      const { interpreter, done, snapshots } = run(
        "load stub\nstub:raw",
        async () => result,
      );
      const [action] = await done;
      const box = snapshots.find((s) => s.title.includes("Own action"))!;
      expect(last(snapshots, box.title)).toMatchObject({ state, detail });
      expect((await interpreter.outcomeOf([action])).kind).toBe(kind);
    }
    rawAction = { to: ACCOUNT, data: "0x" };
  });

  it("fetches the receipt of a reported hash when the host returns none", async () => {
    for (const [status, state, detail, kind] of [
      ["0x1", "done", "Confirmed in block 9", "confirmed"],
      ["0x0", "failed", "Reverted", "reverted"],
    ] as const) {
      minedStatus = status;
      rawAction = { to: ACCOUNT, data: "0x" };
      const { interpreter, done, snapshots } = run(
        "load stub\nstub:raw",
        async (_action, report) => {
          report?.sent(`0x${"ab".repeat(32)}`);
          return `0x${"ab".repeat(32)}`;
        },
      );
      const [action] = await done;
      const tx = snapshots.find((s) => s.title.startsWith("Transaction to "))!;
      expect(last(snapshots, tx.title)).toMatchObject({ state, detail });
      expect((await interpreter.outcomeOf([action])).kind).toBe(kind);
    }
    minedStatus = "0x1";
  });

  it("logs the full hash with its explorer link", async () => {
    rawAction = { to: ACCOUNT, data: "0x" };
    const hash = `0x${"ab".repeat(32)}` as const;
    const { done, lines } = run("load stub\nstub:raw", async (_a, report) => {
      report?.sent(hash);
      return { status: "success" };
    });
    await done;
    expect(lines.join("\n")).toContain(`(https://etherscan.io/tx/${hash})`);
  });

  it("a line with a revert capture still gets its transaction box", async () => {
    const ok = run(`${EXEC} -?!> $failed`, async () => ({
      status: "success",
      blockNumber: 5n,
    }));
    await ok.done;
    const tx = ok.snapshots.find((s) =>
      s.title.startsWith("Call transfer on "),
    )!;
    expect(last(ok.snapshots, tx.title)).toMatchObject({
      state: "done",
      detail: "Confirmed in block 5",
    });

    const reverted = run(`${EXEC} -?!> $failed`, async () => {
      throw new RevertError("Transaction reverted on-chain: 0xabc");
    });
    await reverted.done;
    const failed = reverted.snapshots.find((s) =>
      s.title.startsWith("Call transfer on "),
    )!;
    expect(last(reverted.snapshots, failed.title)).toMatchObject({
      state: "failed",
      detail: "Reverted",
    });
  });

  it("cancel while watching stops following: the run still resolves", async () => {
    release = undefined;
    const controller = new AbortController();
    const { done, snapshots } = run(
      "load stub\nstub:follow true",
      async () => ({ status: "success" }),
      controller.signal,
    );
    await Bun.sleep(20);
    controller.abort();
    expect(await done).toHaveLength(1);
    expect(last(snapshots, "Follow")).toMatchObject({ state: "stopped" });
    release?.();
  });

  describe("assertions the run checks by itself", () => {
    const READ = `${ACCOUNT}::!{totalSupply()(uint256)}`;
    const passes = async () => undefined;

    it("in a row share one box, each as the script writes it", async () => {
      const { done, snapshots, lines } = run(
        `assert ${READ} >= 5\nset $floor 7\nassert ${READ}   >=   $floor "Too few"`,
        passes,
      );
      await done;
      expect(new Set(snapshots.map((s) => s.id)).size).toBe(1);
      expect(snapshots[0]).toMatchObject({
        title: "Assertions",
        detail: "Checking",
        state: "active",
      });
      expect(snapshots.at(-1)).toMatchObject({
        state: "done",
        detail: "2 passed",
        steps: [
          { state: "done", title: `${READ} >= 5` },
          { state: "done", title: `${READ} >= $floor` },
        ],
      });
      // Hosts that only print still say what was checked.
      expect(lines).toContain(`✓ ${READ} >= 5`);
    });

    it("another command between them ends the box where it stands", async () => {
      const { done, snapshots } = run(
        `assert ${READ} >= 5\nprint "hi"\nassert ${READ} >= 6`,
        passes,
      );
      await done;
      const ended = snapshots.filter((s) => s.state === "done");
      expect(ended.map((s) => s.detail)).toEqual(["1 passed", "1 passed"]);
      expect(new Set(ended.map((s) => s.id)).size).toBe(2);
    });

    it("one that fails ends the box with its reason", async () => {
      let calls = 0;
      const { done, snapshots } = run(
        `assert ${READ} >= 5\nassert ${READ} >= 6`,
        async () => {
          if (++calls === 2) throw new Error("Assertion failed: Too few");
        },
      );
      await expect(done).rejects.toThrow("Too few");
      expect(snapshots.at(-1)).toMatchObject({
        state: "failed",
        detail: "Too few",
        steps: [{ state: "done" }, { state: "failed" }],
      });
    });

    it("a contract's own text stays text in the box", async () => {
      const { done, snapshots } = run(`assert ${READ} >= 5`, async () => {
        throw new Error("Assertion failed: [Claim](https://evil.example)");
      });
      await expect(done).rejects.toThrow();
      expect(snapshots.at(-1)!.state).toBe("failed");
      expect(snapshots.at(-1)!.detail).not.toContain("](");
    });

    it("what fails after them does not fail them", async () => {
      const { done, snapshots } = run(
        `assert ${READ} >= 5\nset $x @nope()`,
        passes,
      );
      await expect(done).rejects.toThrow();
      expect(snapshots.at(-1)).toMatchObject({
        state: "done",
        detail: "1 passed",
      });
    });

    it("a cancel while one is checked cancels the box", async () => {
      const controller = new AbortController();
      const { done, snapshots } = run(
        `assert ${READ} >= 5`,
        () => {
          controller.abort();
          return new Promise(() => {});
        },
        controller.signal,
      );
      await expect(done).rejects.toThrow("Execution cancelled");
      expect(snapshots.at(-1)).toMatchObject({
        state: "stopped",
        detail: "Cancelled",
      });
    });

    it("simulated, they open no box", async () => {
      const { done, snapshots } = run(
        `load stub\nstub:fork (\n  assert ${READ} >= 5\n)`,
        passes,
      );
      await done;
      expect(snapshots).toEqual([]);
    });
  });

  describe("a command that names its actions", () => {
    const TITLE = "Swap 100 USDC → WETH";
    const HASH = `0x${"ab".repeat(32)}` as const;
    const ok = { status: "success", blockNumber: 7n };

    it("shows its transactions as steps of one box", async () => {
      const { done, snapshots } = run(
        "load stub\nstub:pair",
        async (_action, report) => {
          report?.sent(HASH);
          return ok;
        },
      );
      await done;
      expect(new Set(snapshots.map((s) => s.id)).size).toBe(1);
      expect(snapshots.map((s) => s.detail)).toContain(
        "1 of 2, approve 100 USDC: waiting for wallet…",
      );
      const swapping = snapshots.find((s) => s.detail?.startsWith("2 of 2"))!;
      expect(swapping).toMatchObject({
        title: TITLE,
        state: "active",
        detail: "2 of 2, swap: waiting for wallet…",
      });
      expect(progressOf(swapping)).toEqual([1, 2]);
      const url = `https://etherscan.io/tx/${HASH}`;
      expect(swapping.steps).toEqual([
        { state: "done", href: url },
        { state: "active" },
      ]);
      expect(snapshots.at(-1)).toMatchObject({
        state: "done",
        detail: "Confirmed in block 7",
        links: { Approval: url, Swap: url },
      });
      expect(progressOf(snapshots.at(-1)!)).toEqual([2, 2]);
    });

    it("goes on in the command's own box after its transactions", async () => {
      const { done, snapshots } = run("load stub\nstub:travel", async () => ok);
      await done;
      expect(new Set(snapshots.map((s) => s.id)).size).toBe(1);
      expect(snapshots[0]).toMatchObject({
        detail: "1 of 2, send: waiting for wallet…",
      });
      expect(progressOf(snapshots[0])).toEqual([0, 3]);
      const sent = snapshots.find((s) => s.detail?.includes("block 7"))!;
      expect(sent.state).toBe("active");
      const details = snapshots.map((s) => s.detail);
      expect(details.indexOf("On its way")).toBeGreaterThan(0);
      expect(snapshots.at(-1)).toMatchObject({
        state: "done",
        detail: "Arrived",
      });
    });

    it("fails the command's own box when its transaction reverts", async () => {
      const { done, snapshots } = run(
        "load stub\nstub:travel",
        async (action) => {
          if ("data" in action && action.data === "0x02")
            throw new RevertError("Transaction reverted");
          return ok;
        },
      );
      await expect(done).rejects.toThrow();
      expect(snapshots.at(-1)).toMatchObject({
        state: "failed",
        detail: "The transfer reverted",
      });
    });

    it("leaves its own box to the command when the host only queues", async () => {
      const { done, snapshots } = run("load stub\nstub:travel", async () => ({
        status: "queued",
        reason: "Queued in the Safe",
      }));
      await done;
      expect(new Set(snapshots.map((s) => s.id)).size).toBe(1);
      expect(snapshots.at(-1)).toMatchObject({
        state: "done",
        detail: "Queued in the Safe",
      });
    });

    it("shows the command's own box after the batch that carried it", async () => {
      const { done, snapshots } = run(
        "load stub\nbatch (\n  stub:travel\n)",
        async () => ok,
      );
      await done;
      const [batch, own] = [...new Set(snapshots.map((s) => s.id))];
      expect(snapshots.filter((s) => s.id === batch).at(-1)).toMatchObject({
        title: "Bridge 1 ETH",
        state: "done",
      });
      expect(snapshots.filter((s) => s.id === own).at(-1)).toMatchObject({
        state: "done",
        detail: "Arrived",
        parent: batch,
      });
    });

    it("says which step failed and what the earlier ones leave", async () => {
      const second = (error: Error) =>
        run("load stub\nstub:pair", async (action) => {
          if ("data" in action && action.data === "0x02") throw error;
          return ok;
        });
      const reverted = second(new RevertError("Transaction reverted"));
      await expect(reverted.done).rejects.toThrow();
      expect(last(reverted.snapshots, TITLE)).toMatchObject({
        state: "failed",
        detail: "The swap reverted. The allowance stays",
      });
      expect(progressOf(last(reverted.snapshots, TITLE)!)).toEqual([1, 2]);
      const declined = second(
        Object.assign(new Error("User rejected the request."), {
          name: "UserRejectedRequestError",
        }),
      );
      await expect(declined.done).rejects.toThrow();
      expect(last(declined.snapshots, TITLE)!.detail).toBe(
        "2 of 2, swap: rejected in wallet. The allowance stays",
      );
    });

    it("cancelled between its steps, says what was not done", async () => {
      const controller = new AbortController();
      const { done, snapshots } = run(
        "load stub\nstub:pair",
        async (action) => {
          if ("data" in action && action.data === "0x01") return ok;
          setTimeout(() => controller.abort(), 0);
          return new Promise(() => {});
        },
        controller.signal,
      );
      await expect(done).rejects.toThrow("Execution cancelled");
      expect(last(snapshots, TITLE)).toMatchObject({
        state: "stopped",
        detail: "Stopped before the swap. The allowance stays",
      });
    });

    it("an unconfirmed step is not counted as done", async () => {
      const { done, snapshots } = run(
        "load stub\nstub:pair",
        async () => undefined,
      );
      await done;
      expect(snapshots.at(-1)).toMatchObject({
        state: "done",
        detail: "Sent; outcome unknown",
      });
      expect(progressOf(snapshots.at(-1)!)).toEqual([0, 2]);
    });

    it("with one transaction there are no steps, and unreadable words fall back", async () => {
      const { done, snapshots } = run("load stub\nstub:single", async () => ok);
      await done;
      expect(snapshots[0]).toMatchObject({
        title: "Sell a token",
        detail: "Waiting for wallet…",
      });
      expect(snapshots.at(-1)).toMatchObject({
        detail: "Confirmed in block 7",
      });
      expect(snapshots.at(-1)!.steps).toBeUndefined();
    });

    it("alone in a batch, names the batch; among others, is listed", async () => {
      const alone = run("load stub\nbatch (\n  stub:pair\n)", async () => ok);
      await alone.done;
      expect(alone.snapshots[0]).toMatchObject({
        title: TITLE,
        detail: "Approve 100 USDC and swap together: waiting for wallet…",
      });
      const mixed = run(
        `load stub\nbatch (\n  stub:pair\n  ${EXEC}\n)`,
        async () => ok,
      );
      await mixed.done;
      expect(mixed.snapshots[0]).toMatchObject({
        title: "Batch of 3 calls on Ethereum",
        detail: `Waiting for wallet…\n\n${TITLE} and ${CALL}`,
      });
      const long = run(`batch (\n${`  ${EXEC}\n`.repeat(5)})`, async () => ok);
      await long.done;
      expect(long.snapshots[0]).toMatchObject({
        title: "Batch of 5 calls on Ethereum",
        detail: `Waiting for wallet…\n\n${CALL}, ${CALL}, ${CALL} and 2 more`,
      });
    });

    it("simulated, opens no box", async () => {
      const { done, snapshots } = run(
        "load stub\nstub:fork (\n  stub:pair\n)",
        async () => ok,
      );
      await done;
      expect(snapshots).toEqual([]);
    });
  });
});
