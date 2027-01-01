import { describe, expect, it } from "bun:test";
import "../../setup.js";

import {
  type Action,
  ErrorException,
  ExitSignal,
  phrase,
  RevertError,
} from "@evmcrispr/sdk";
import { progressOf } from "@evmcrispr/test-utils/evml";
import { ACCOUNT, HASH, MINED, runTasks, tx } from "./tasks";

const SIGN: Action = { type: "wallet", method: "personal_sign", params: [] };

describe("A task that works", () => {
  for (const optional of [false, true]) {
    it(`stops on an explicit exit during work (optional=${optional})`, async () => {
      const { done, last, sent } = runTasks(
        {
          go: async ({ report }) => {
            await report.task("Read").work(
              "read",
              async () => {
                throw new ExitSignal();
              },
              { optional },
            );
          },
          next: async () => [tx()],
        },
        "stub:go\nstub:next",
      );
      const outcome = await done.catch((err) => err);
      expect(sent).toEqual([]);
      expect(outcome).toBeInstanceOf(ExitSignal);
      expect(last()).toMatchObject({ state: "stopped", detail: "Stopped" });
    });
  }

  it("shows a completion even when the task needed no steps", async () => {
    const { done, last } = runTasks(
      { go: async ({ report }) => report.task("Read").done("Already current") },
      "stub:go",
    );
    await done;
    expect(last()).toMatchObject({ state: "done", detail: "Already current" });
  });

  it("sends a plain RPC request without opening a transaction box", async () => {
    const { done, sent, all } = runTasks(
      { go: async () => [{ type: "rpc", method: "eth_chainId", params: [] }] },
      "stub:go",
    );
    await done;
    expect(sent).toHaveLength(1);
    expect(all).toEqual([]);
  });

  it("does not start a step after its command was cancelled", async () => {
    const controller = new AbortController();
    const ran: string[] = [];
    const { done } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Save");
          controller.abort();
          await task.work("save", async () => {
            ran.push("save");
          });
        },
      },
      "stub:go",
      { signal: controller.signal },
    );
    await expect(done).rejects.toThrow("Execution cancelled");
    expect(ran).toEqual([]);
  });

  it("stops a command when its first step finishes and cancels in the same turn", async () => {
    const controller = new AbortController();
    const ran: string[] = [];
    const { done } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Save");
          await task.work("prepare", async () => {
            controller.abort();
          });
          ran.push("next");
        },
      },
      "stub:go",
      { signal: controller.signal },
    );
    await expect(done).rejects.toThrow("Execution cancelled");
    expect(ran).toEqual([]);
  });
  it("fills its step with what it is busy with", async () => {
    const { done, entries, details, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report
            .task("Prove")
            .plan([{ title: "fetch" }, { title: "prove" }]);
          await task.work("fetch the circuit", async (busy) => {
            await Promise.resolve();
            for (let i = 0; i <= 1000; i++)
              busy("Downloading", { done: i, total: 1000 });
          });
          await task.work("prove", async (busy) => busy("Proving"));
          task.done("Proved");
        },
      },
      "stub:go",
    );
    await done;
    expect(details().slice(0, 2)).toEqual(["Fetch the circuit", "Downloading"]);
    expect(entries.map((e) => e.steps?.[0])).toContainEqual({
      state: "active",
      fill: 0.5,
    });
    const fetching = entries.filter((e) => e.detail === "Downloading");
    expect(fetching.length).toBeLessThan(25);
    const proving = entries.find((e) => e.detail === "Proving")!;
    expect(proving.steps).toEqual([{ state: "done" }, { state: "active" }]);
    expect(last()).toMatchObject({ state: "done", detail: "Proved" });
    expect(progressOf(last()!)).toEqual([2, 2]);
  });

  it("opens with what it is busy with, when it says so at once", async () => {
    const { done, details } = runTasks(
      {
        go: async ({ report }) => {
          await report.task("Prove it").work("prove it", async (busy) => {
            busy("Generating the proof");
          });
        },
      },
      "stub:go",
    );
    await done;
    expect(new Set(details())).toEqual(new Set(["Generating the proof"]));
  });

  it("ends with how much of what it needs it has", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Sign it");
          await task.work("sign it", async () => {});
          task.done("Confirmed, 1 of 2", { amount: [1, 2] });
        },
      },
      "stub:go",
    );
    await done;
    expect(last()).toMatchObject({
      state: "done",
      detail: "Confirmed, 1 of 2",
      amount: { done: 1, total: 2 },
    });
  });

  it("fails with what it threw, which the script gets", async () => {
    const work = (failed?: (reason: string) => string | undefined) =>
      runTasks(
        {
          go: async ({ report }) => {
            await report
              .task("Prove")
              .plan([{ title: "a" }, { title: "b" }])
              .work(
                "prove",
                async () => {
                  throw new ErrorException(
                    "circom:prove: the [witness](https://x.example) is wrong",
                  );
                },
                { failed },
              );
          },
        },
        "stub:go",
      );
    const plain = work();
    await expect(plain.done).rejects.toThrow("circom:prove: the [witness]");
    expect(plain.last()).toMatchObject({ state: "failed", severity: "error" });
    expect(plain.last()!.detail).toStartWith("The witness");
    expect(plain.last()!.detail).not.toContain("](");
    expect(plain.last()!.steps).toEqual([
      { state: "failed" },
      { state: "pending" },
    ]);

    const said = work(() => "The inputs do not fit the circuit");
    await expect(said.done).rejects.toThrow("circom:prove");
    expect(said.last()!.detail).toBe("The inputs do not fit the circuit");
  });

  it("stops when the run is cancelled, whatever it is doing", async () => {
    const controller = new AbortController();
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          await report.task("Prove").work("prove", () => {
            setTimeout(() => controller.abort(), 0);
            return new Promise(() => {});
          });
        },
      },
      "stub:go",
      { signal: controller.signal },
    );
    await expect(done).rejects.toThrow("Execution cancelled");
    expect(last()).toMatchObject({ state: "stopped", detail: "Cancelled" });
  });

  it("a task that was over stays so when the next one throws", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const first = report.task("First").done("Saved");
          await first.work("save", async () => {});
          await report.task("Second").work("save", async () => {
            throw new Error("no server");
          });
        },
      },
      "stub:go",
    );
    await expect(done).rejects.toThrow("no server");
    expect(last("First")).toMatchObject({ state: "done", detail: "Saved" });
    expect(last("Second")).toMatchObject({
      state: "failed",
      detail: "No server",
    });
  });

  it("goes on after what is optional, and says what was not done", async () => {
    const save = (undone?: string) =>
      runTasks(
        {
          go: async ({ report }) => {
            const task = report
              .task("Save", { listed: true })
              .plan(["a", "b", "c"].map((title) => ({ title })));
            for (const name of ["a", "b", "c"]) {
              const saved = await task.work(
                phrase("$name", { name }),
                async () => {
                  if (name === "b")
                    throw new Error("the project is not active");
                  return name;
                },
                { optional: true, undone },
              );
              expect(saved).toBe(name === "b" ? undefined : name);
            }
          },
        },
        "stub:go",
      );
    const { done, last } = save("not saved");
    await done;
    expect(last()).toMatchObject({
      state: "failed",
      detail: "1 of 3 not saved: the project is not active",
      listed: true,
      steps: [
        { title: "a", state: "done" },
        { title: "b", state: "failed" },
        { title: "c", state: "done" },
      ],
    });
    const other = save();
    await other.done;
    expect(other.last()!.detail).toStartWith("1 of 3 not done: ");
  });

  it("completes several steps at once, none, or one in two calls", async () => {
    const { done, entries } = runTasks(
      {
        go: async ({ report }) => {
          const task = report
            .task("Install")
            .plan(["a", "b", "c", "d"].map((title) => ({ title })));
          await task.work("fund", async () => {}, { step: 0 });
          await task.work("deploy", async () => {}, { step: 0 });
          await task.work("sign", async () => {}, { uncounted: true });
          await task.work("save", async () => {}, { steps: 3 });
          task.note("All there");
        },
      },
      "stub:go",
    );
    await done;
    const at = (detail: string) =>
      progressOf(entries.find((e) => e.detail === detail)!);
    expect(at("Fund")).toEqual([0, 4]);
    expect(at("Deploy")).toEqual([0, 4]);
    expect(at("Sign")).toEqual([1, 4]);
    expect(at("Save")).toEqual([1, 4]);
    expect(at("All there")).toEqual([4, 4]);
  });

  it("then sends, in the same entry", async () => {
    const { done, entries, details, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Deploy");
          await task.work("compile", async () => {});
          return task.send("deploy", tx(), { noun: "deployment" });
        },
      },
      "stub:go",
    );
    await done;
    expect(new Set(entries.map((e) => e.id)).size).toBe(1);
    expect(details().at(-1)).toBe("Confirmed in block 7");
    expect(progressOf(last()!)).toEqual([2, 2]);
  });

  it("ends with the batch that sends what it made", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Deploy");
          await task.work("compile", async () => {});
          return task.send("deploy", tx());
        },
      },
      "batch (\n  stub:go\n)",
    );
    await done;
    expect(last("Deploy")!.state).toBe("done");
  });
});

describe("A task that asks the wallet", () => {
  const sign = (
    send: (action: Action) => Promise<unknown>,
    signal?: AbortSignal,
  ) =>
    runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Sign");
          const signature = await task.ask("sign", SIGN, {
            say: (status) => phrase("$status Hash 0xabc", { status }),
          });
          task.done(
            phrase("Signed $signature", { signature: String(signature) }),
          );
        },
      },
      "stub:go",
      { send, signal },
    );

  it("gets its answer, and shows what must be seen meanwhile", async () => {
    const { done, details, last } = sign(async () => "0x1234");
    await done;
    expect(details()[0]).toBe("Waiting for wallet… Hash 0xabc");
    expect(last()).toMatchObject({ state: "done", detail: "Signed 0x1234" });
  });

  it("checks what it depends on before it asks, and once more when it was answered", async () => {
    for (const fails of [undefined, false, true]) {
      const order: string[] = [];
      const { done } = runTasks(
        {
          go: async ({ report }) => {
            await report.task("Sign").ask("sign", SIGN, {
              async still(live, answered) {
                order.push(`${answered} on ${await live.getChainId()}`);
                if (answered === fails) throw new ErrorException("expired");
              },
            });
            order.push("went on");
          },
        },
        "stub:go",
        {
          send: async () => {
            order.push("asked");
            return "0x1234";
          },
        },
      );
      const error = await done.then(
        () => undefined,
        (err) => err.message,
      );
      const [chain] = order[0].split(" ").slice(2);
      const all = [`false on ${chain}`, "asked", `true on ${chain}`, "went on"];
      expect(order).toEqual(
        fails === undefined ? all : all.slice(0, fails ? 3 : 1),
      );
      if (fails === undefined) expect(error).toBeUndefined();
      else expect(error).toContain("expired");
    }
  });

  it("says that it was declined", async () => {
    const { done, last } = sign(async () => {
      throw Object.assign(new Error("User rejected the request."), {
        name: "UserRejectedRequestError",
      });
    });
    await expect(done).rejects.toThrow();
    expect(last()).toMatchObject({
      state: "failed",
      detail: "Rejected in wallet",
    });
  });

  const create = (send: (action: Action) => Promise<unknown>) => {
    const receipts: unknown[] = [];
    const run = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Create").done("Created");
          receipts.push(
            await task.ask("create", tx(), {
              failed: (reason) => `Not created: ${reason}`,
            }),
          );
        },
      },
      "stub:go",
      { send },
    );
    return { ...run, receipts };
  };

  it("cannot turn a failure after an inline send into a pre-send refusal", async () => {
    let calls = 0;
    const { done } = runTasks(
      {
        go: async ({ report }) => {
          await report.task("Create").ask("create", tx());
          throw new ErrorException("could not save the receipt");
        },
      },
      "stub:go =?!> $ignored",
      {
        send: async () => {
          calls++;
          return MINED;
        },
      },
    );
    await expect(done).rejects.toThrow("could not save the receipt");
    expect(calls).toBe(1);
  });

  it("waits for a transaction to be mined", async () => {
    const mined = create(async () => MINED);
    await mined.done;
    expect(mined.receipts).toEqual([MINED]);
    expect(mined.last()!.detail).toBe("Created");

    const hash = create(async () => HASH);
    await hash.done;
    expect(hash.receipts[0]).toMatchObject({ status: "success" });
  });

  it("keeps the link to its transaction in the command's words", async () => {
    const { done, details } = runTasks(
      {
        go: async ({ report }) => {
          await report.task("Install").ask("deploy it", tx(), {
            say: (status) => phrase("Deploying X: $status", { status }),
          });
        },
      },
      "stub:go",
      {
        send: async (_, sending) => {
          sending?.sent(HASH);
          return MINED;
        },
      },
    );
    await done;
    const plain = runTasks(
      {
        go: async ({ report }) => {
          await report.task("Install").ask("deploy it", tx());
        },
      },
      "stub:go",
      {
        send: async (_, sending) => {
          sending?.sent(HASH);
          return MINED;
        },
      },
    );
    await plain.done;
    expect(plain.details().join()).toContain("](http");
    expect(details()[0]).toBe("Deploying X: Waiting for wallet…");
    expect(details().map((text) => text.replace("Deploying X: ", ""))).toEqual(
      plain.details(),
    );
  });

  it("throws when the transaction reverted", async () => {
    const { done, last } = create(async () => {
      throw new RevertError("Transaction reverted");
    });
    await expect(done).rejects.toThrow("reverted");
    expect(last()).toMatchObject({
      state: "failed",
      detail: "Not created: Reverted",
    });
  });

  it("takes one transaction, whose end it can tell", async () => {
    const { done, sent } = runTasks(
      {
        go: async ({ report }) => {
          await report.task("Create").ask("create", {
            type: "batched",
            chainId: 1,
            from: ACCOUNT,
            actions: [tx()],
          } as Action);
        },
      },
      "stub:go",
      { send: async () => ({ status: "reverted" }) },
    );
    await expect(done).rejects.toThrow("one transaction at a time");
    expect(sent).toEqual([]);
  });

  it("cleans why it failed, also in the command's words", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          await report.task("Create").work(
            "create",
            async () => {
              throw new Error("see [this](https://x.example)");
            },
            { failed: (reason) => `Not created: ${reason}` },
          );
        },
      },
      "stub:go",
    );
    await expect(done).rejects.toThrow("see");
    expect(last()!.detail).toBe("Not created: see this(https:/x.example)");
  });
});
