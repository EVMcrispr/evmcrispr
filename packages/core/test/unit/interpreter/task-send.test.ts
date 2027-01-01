import { describe, expect, it } from "bun:test";
import "../../setup.js";

import {
  type CommandReport,
  described,
  phrase,
  RevertError,
} from "@evmcrispr/sdk";
import { progressOf } from "@evmcrispr/test-utils/evml";
import { ACCOUNT, EXEC, HASH, MINED, runTasks, tx } from "./tasks";

const deposit = (report: CommandReport) =>
  report
    .task("Deposit 5 DAI")
    .send("approve", tx("0x01"), {
      noun: "approval",
      leaves: "The allowance stays",
    })
    .send("deposit", tx("0x02"), { noun: "deposit" });

describe("A task that sends", () => {
  it("says which command of the script its box is of, each time it runs", async () => {
    const { done, entries } = runTasks(
      { go: async ({ report }) => deposit(report) },
      "loop $i of [1 2] (\n  stub:go\n)",
    );
    await done;
    const boxes = new Map(entries.map(({ id, of }) => [id, of]));
    expect([...boxes.values()]).toEqual([
      { line: 3, col: 2 },
      { line: 3, col: 2 },
    ]);
  });

  it("checks every action before sending a line with transaction captures", async () => {
    const { done, sent } = runTasks(
      {
        go: async () => [
          tx(),
          { type: "rpc", method: "eth_chainId", params: [] },
        ],
      },
      "stub:go $> $hash",
    );
    await expect(done).rejects.toThrow("captures require transaction actions");
    expect(sent).toEqual([]);
  });

  it("drops the line's CREATE reservation if its first send reverts", async () => {
    const key = `1:${ACCOUNT.toLowerCase()}`;
    const observed: number[] = [];
    const { done, sent } = runTasks(
      {
        reserve: async (_, module) => {
          await module.reserveNextAddress(ACCOUNT, { nonce: 3n });
        },
        go: async (_, module) => {
          await module.reserveNextAddress(ACCOUNT, { nonce: 9n });
          return [tx(), tx("0x02")];
        },
        check: async (_, module) => {
          observed.push(module.nonces[key]);
        },
      },
      "stub:reserve\nstub:go -!> $failed\nstub:check",
      {
        send: async () => {
          throw new RevertError("Transaction reverted");
        },
      },
    );
    await done;
    expect(sent).toHaveLength(1);
    expect(observed).toEqual([4]);
  });

  it("has no steps when it sends one transaction", async () => {
    const { done, last } = runTasks(
      { go: async ({ report }) => report.task("Transfer").send("send", tx()) },
      "stub:go",
      {
        send: async (_, report) => {
          report?.sent(HASH);
          return MINED;
        },
      },
    );
    await done;
    expect(last()).toMatchObject({
      title: "Transfer",
      state: "done",
      detail: "Confirmed in block 7",
    });
    expect(last()!.steps).toBeUndefined();
  });

  it("has a step per transaction", async () => {
    const { done, details, last } = runTasks(
      { go: async ({ report }) => deposit(report) },
      "stub:go",
    );
    await done;
    expect(details()).toContain("1 of 2, approve: waiting for wallet…");
    expect(details()).toContain("2 of 2, deposit: waiting for wallet…");
    expect(progressOf(last()!)).toEqual([2, 2]);
  });

  it("says what a step that reverts leaves on chain", async () => {
    const { done, last } = runTasks(
      { go: async ({ report }) => deposit(report) },
      "stub:go",
      {
        send: async (action) => {
          if ("data" in action && action.data === "0x02")
            throw new RevertError("Transaction reverted");
          return MINED;
        },
      },
    );
    await expect(done).rejects.toThrow();
    expect(last()).toMatchObject({
      state: "failed",
      detail: "The deposit reverted. The allowance stays",
    });
  });

  it("has no step for actions that are not there", async () => {
    const { done, details, last } = runTasks(
      {
        go: async ({ report }) =>
          report.task("Deposit").send("approve", []).send("deposit", tx()),
      },
      "stub:go",
    );
    await done;
    expect(details()[0]).toBe("Waiting for wallet…");
    expect(last()!.steps).toBeUndefined();
  });

  it("keeps the words an action was given before", async () => {
    const { done, details } = runTasks(
      {
        go: async ({ report }) =>
          report
            .task("Deposit")
            .send(
              "approve",
              described(tx(), "approve 5 DAI", { noun: "approval" }),
            )
            .send("deposit", tx("0x02")),
      },
      "stub:go",
    );
    await done;
    expect(details()[0]).toBe("1 of 2, approve 5 DAI: waiting for wallet…");
  });

  it("shows nothing before its first step starts", async () => {
    const { done, entries } = runTasks(
      {
        go: async ({ report }) => {
          report
            .task("Deposit")
            .plan([{ title: "deposit" }])
            .note("Checking");
          throw new Error("paused");
        },
      },
      "stub:go",
    );
    await expect(done).rejects.toThrow("paused");
    expect(entries).toEqual([]);
  });

  it("is listed by the batch it is in", async () => {
    const { done, entries } = runTasks(
      { go: async ({ report }) => deposit(report) },
      `batch (\n  stub:go\n  ${EXEC}\n)`,
    );
    await done;
    expect(entries[0]).toMatchObject({
      title: "Batch of 3 calls on Ethereum",
      detail: `Waiting for wallet…\n\nDeposit 5 DAI and Call nothing on ${ACCOUNT}`,
    });
  });

  it("carries its warning to the end", async () => {
    const { done, details, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Deposit").send("deposit", tx());
          task.warn(phrase("Only $count signer is left", { count: "one" }));
          return task;
        },
      },
      "stub:go",
    );
    await done;
    // Also while there is time to decline it.
    expect(details()[0]).toBe("Waiting for wallet…\n\nOnly one signer is left");
    expect(last()).toMatchObject({
      state: "done",
      severity: "warning",
      detail: "Confirmed in block 7\n\nOnly one signer is left",
    });
  });

  it("in a batch, says its warning by itself", async () => {
    const { done, all } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Deposit").send("deposit", tx());
          task.warn("One signer is left");
          return task;
        },
      },
      "batch (\n  stub:go\n)",
    );
    await done;
    expect(all[0]).toMatchObject({
      title: "Deposit: One signer is left",
      state: "done",
      severity: "warning",
    });
  });

  it("ends with what it says, and its links", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report
            .task("Create a Safe", { links: { App: "https://a.example" } })
            .send("create", tx())
            .done(phrase("Safe $safe created", { safe: ACCOUNT }));
          task.link("Docs", "https://b.example");
          return task;
        },
      },
      "stub:go",
    );
    await done;
    expect(last()).toMatchObject({
      state: "done",
      detail: `Safe ${ACCOUNT} created`,
      links: { App: "https://a.example", Docs: "https://b.example" },
    });
  });

  it("does not say it was made when that is not known", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) =>
          report
            .task("Create a Safe")
            .send("create", tx())
            .done("Safe created"),
      },
      "stub:go",
      { send: async () => ({ status: "queued", reason: "Queued in a Safe" }) },
    );
    await done;
    expect(last()).toMatchObject({ state: "done", detail: "Queued in a Safe" });
  });

  it("counts the steps that were over before it", async () => {
    const { done, entries, last } = runTasks(
      {
        go: async ({ report }) =>
          report.task("Claim", { before: 2 }).send("claim", tx()),
      },
      "stub:go",
    );
    await done;
    expect(progressOf(entries[0])).toEqual([2, 3]);
    expect(progressOf(last()!)).toEqual([3, 3]);
  });

  it("must be returned", async () => {
    const { done, sent } = runTasks(
      {
        go: async ({ report }) => {
          report.task("Lost").send("send", tx());
          return report.task("Kept").send("send", tx("0x02"));
        },
      },
      "stub:go",
    );
    await expect(done).rejects.toThrow(
      "a task with transactions must be returned",
    );
    expect(sent).toEqual([]);
  });

  it("is a new one each time its command runs", async () => {
    const { done, entries } = runTasks(
      { go: async ({ report }) => deposit(report) },
      "loop $i of [1 2] (\n  stub:go\n)",
    );
    await done;
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(2);
  });

  it("simulated, only sends", async () => {
    const { done, entries } = runTasks(
      { go: async ({ report }) => deposit(report) },
      "stub:fork (\n  stub:go\n)",
    );
    await done;
    expect(entries).toEqual([]);
  });
});

describe("report.entry", () => {
  it("opens an entry for what a task cannot say", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const entry = report.entry({ title: "TWAP" });
          entry.update({ detail: "1 of 3" });
          entry.done("All filled");
        },
      },
      "stub:go",
    );
    await done;
    expect(last()).toMatchObject({ title: "TWAP", detail: "All filled" });
  });
});

describe("A task whose transactions are not sent", () => {
  it("still says where it stood before them", async () => {
    const { done, last } = runTasks(
      {
        go: async ({ report }) => {
          const task = report.task("Permit 5 DAI");
          task.plan([{ title: "sign" }, { title: "submit" }]);
          await task.work("sign", async () => {});
          task.note("Signed");
          task.warn("The deadline is close");
          return task.send("submit the permit", tx(), { noun: "permit" });
        },
      },
      "stub:go",
      { send: null },
    );
    await done;
    expect(last()!.detail).toStartWith("Signed. ");
    expect(last()!.detail!.length).toBeGreaterThan("Signed. ".length);
  });
});
