import { describe, expect, it } from "bun:test";
import "../../setup.js";

import {
  type Action,
  type BlockExpressionNode,
  phrase,
  RevertError,
} from "@evmcrispr/sdk";
import { EXEC, MINED, runTasks, tx } from "./tasks";

const SIGN: Action = { type: "wallet", method: "personal_sign", params: [] };
const HOSTILE = "nope [click](https://evil.example/x) `code` **b**\nnew line";

describe("When a task ends", () => {
  it("ends when it says it is done, not when its command returns", async () => {
    const seen: (string | undefined)[] = [];
    const run = runTasks(
      {
        go: async ({ report }) => {
          const login = report.task("Sign in");
          await login.ask("sign in", SIGN);
          login.done(phrase("Signed in as $who", { who: "me" }));
          await report.task("Donate").ask("donate", tx());
        },
      },
      "stub:go",
      {
        send: async (action) => {
          if (!("to" in action)) return "0xsig";
          seen.push(run.last("Sign in")?.state);
          return MINED;
        },
      },
    );
    await run.done;
    expect(seen).toEqual(["done"]);
    expect(run.last("Sign in")).toMatchObject({ detail: "Signed in as me" });
  });

  it("may say how it ends before its transactions, in one go", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Install");
          await task.work("compile", async () => {});
          return task.done("Installed").send("deploy", tx());
        },
      },
      "stub:go",
      {
        send: async () => {
          expect(last()!.state).toBe("active");
          return MINED;
        },
      },
    );
    await done;
    expect(last()).toMatchObject({ state: "done", detail: "Installed" });
  });

  it("keeps its own end when a later task fails, also without a last word", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          await report.task("First").work("compile", async () => {});
          await report.task("Second").work("deploy", async () => {
            throw new Error("no server");
          });
        },
      },
      "stub:go",
    );
    await expect(done).rejects.toThrow("no server");
    expect(last("First")).toMatchObject({ state: "done", detail: "Compile" });
    expect(last("Second")).toMatchObject({ state: "failed" });
  });

  it("is not over with steps left, or when it was the last one at work", async () => {
    const planned = runTasks(
      {
        go: async ({ report }) => {
          const first = report
            .task("First")
            .plan([{ title: "a" }, { title: "b" }]);
          await first.work("a", async () => {});
          await report.task("Second").work("c", async () => {});
          throw new Error("no server");
        },
      },
      "stub:go",
    );
    await expect(planned.done).rejects.toThrow();
    expect(planned.last("First")!.state).toBe("failed");
    expect(planned.last("Second")!.state).toBe("failed");
  });

  it("fails when its work fails, whatever it was to say at the end", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Deploy").done("Deployed");
          await task.work("compile", async () => {});
          await task.work("upload", async () => {
            throw new Error("no server");
          });
        },
      },
      "stub:go",
    );
    await expect(done).rejects.toThrow("no server");
    expect(last()).toMatchObject({ state: "failed", detail: "No server" });
  });

  it("lets go of what it carries when its transaction fails", async () => {
    const { done, last } = runTasks(
      {
        outer: async ({ report, interpreters }, _module, block) => {
          const inner = (await interpreters.interpretNode(
            block as BlockExpressionNode,
          )) as Action[];
          return report
            .task("Outer")
            .send("send", tx())
            .wait(1, { read: () => async () => ({ over: 1, end: "done" }) })
            .carry(inner);
        },
        inner: async ({ report }) =>
          report
            .task("Inner", { showWhenConfirmed: false })
            .send("send", tx("0x02"))
            .wait(1, { read: () => async () => ({ over: 1, end: "done" }) }),
      },
      `stub:outer (\n  stub:inner\n) -!> $why\n${EXEC}`,
      {
        send: async (action) => {
          if ("data" in action && action.data === "0x01")
            throw new RevertError("execution reverted", "0x");
          return MINED;
        },
      },
    );
    await done;
    expect(last("Inner")!.state).toBe("failed");
  }, 3000);
});

describe("What others wrote in a failure", () => {
  const clean = (text: string | undefined) => {
    expect(text).toContain("nope");
    expect(text).not.toContain("](");
    expect(text).not.toMatch(/[`*\n]/);
  };

  it("makes no link in an entry, whoever says it", async () => {
    const fails = async () => {
      throw new Error(HOSTILE);
    };
    const go = (run: Parameters<typeof runTasks>[0]["go"]) => ({ go: run });

    const sent = runTasks(
      go(async ({ report }) => report.task("T").send("send", tx())),
      "stub:go",
      { send: fails },
    );
    await expect(sent.done).rejects.toThrow("[click]");
    clean(sent.last()!.detail);

    const asked = runTasks(
      go(async ({ report }) => {
        await report.task("T").ask("deploy", tx());
      }),
      "stub:go",
      { send: fails },
    );
    await expect(asked.done).rejects.toThrow();
    clean(asked.last()!.detail);

    const alone = runTasks({}, EXEC, { send: fails });
    await expect(alone.done).rejects.toThrow();
    clean(alone.last()!.detail);

    const queued = runTasks(
      go(async ({ report }) => report.task("T").send("send", tx())),
      "stub:go",
      { send: async () => ({ status: "queued", reason: HOSTILE }) },
    );
    await queued.done;
    clean(queued.last()!.detail);

    const waits = runTasks(
      go(async ({ report }) =>
        report
          .task("T")
          .send("send", tx())
          .wait(1, {
            read: () => {
              throw new Error(HOSTILE);
            },
          }),
      ),
      "stub:go",
    );
    await waits.done.catch(() => {});
    clean(waits.last()!.detail);

    const stopped = runTasks(
      {
        open: async ({ report }) => {
          report.entry({ title: "T" });
        },
        ...go(async () => fails()),
      },
      "stub:open\nstub:go",
    );
    await expect(stopped.done).rejects.toThrow();
    clean(stopped.last()!.detail);
  });
});
