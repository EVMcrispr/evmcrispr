import { describe, expect, it } from "bun:test";
import type { EntryHandle, EntryUpdate } from "../../src/types/entries";
import {
  type ReadStage,
  type ReadStages,
  readStages,
} from "../../src/utils/stages";

const now = () => Math.floor(Date.now() / 1000);

/** Reads `stages` (an Error is a reading that fails; the last one stays). */
async function follow(
  stages: (ReadStage | Error)[],
  options: Partial<ReadStages> = {},
) {
  const updates: EntryUpdate[] = [];
  let reads = 0;
  const entry: Pick<EntryHandle, "update" | "poll"> = {
    update: (u) => updates.push(u),
    poll: async (step) => {
      for (let i = 0; i < 20; i++)
        if ((await step().catch(() => "continue")) === "stop") return;
    },
  };
  const ended = await readStages(entry, {
    before: 1,
    total: 3,
    read: async () => {
      const stage = stages[Math.min(reads++, stages.length - 1)];
      if (stage instanceof Error) throw stage;
      return stage;
    },
    ...options,
  });
  return {
    updates,
    ends: ended ? [`${ended.end}: ${ended.detail}`] : [],
    reads,
  };
}

describe("SDK > readStages", () => {
  it("shows the steps that are over and ends with its last stage", async () => {
    const { updates, ends } = await follow([
      { over: 0, detail: "Waiting" },
      { over: 2, detail: "Arrived", end: "done" },
    ]);
    expect(updates[0]).toMatchObject({
      detail: "Waiting",
      steps: [{ state: "done" }, { state: "active" }, { state: "pending" }],
    });
    expect(updates.at(-1)!.steps).toEqual([
      { state: "done" },
      { state: "done" },
      { state: "done" },
    ]);
    expect(ends).toEqual(["done: Arrived"]);
  });

  it("counts down to a near step and ends with the date of a far one", async () => {
    const eta = { label: "Opens in", due: "Opening", dated: "Opens" };
    const { updates, ends } = await follow(
      [
        {
          over: 0,
          detail: "Sent",
          eta: { ...eta, until: now() + 30 },
        },
        {
          over: 1,
          detail: "Voting",
          eta: { ...eta, until: 1_798_106_400 + 86_400 * 3650 },
        },
      ],
      { timing: { every: 1, dated: 60_000 } },
    );
    expect(updates[0].eta).toMatchObject({
      label: "Opens in",
      step: 1,
    });
    expect(updates.at(-1)!.eta).toBeNull();
    expect(ends[0]).toMatch(/^done: Voting\. Opens 2\d \w{3} 2036, 10:00 UTC$/);
  });

  it("believes a failure only when two readings agree", async () => {
    const failed = { detail: "Defeated", end: "failed" } as const;
    expect(
      (await follow([failed, { detail: "Passed", end: "done" }])).ends,
    ).toEqual(["done: Passed"]);
    expect((await follow([failed])).ends).toEqual(["failed: Defeated"]);
  });

  it("skips a reading of a node that is behind", async () => {
    const { updates } = await follow(
      [
        { over: -1, detail: "Succeeded", end: "done" },
        { over: 1, detail: "Queued", end: "done" },
      ],
      { atLeast: 1 },
    );
    expect(updates).toHaveLength(1);
  });

  it("says it cannot be read only when it never could", async () => {
    const down = new Error("reverted");
    expect((await follow([down], { unread: "Sent" })).ends).toEqual([
      "done: Sent",
    ]);
    const { ends, reads } = await follow([{ over: 0, detail: "On" }, down], {
      unread: "Sent",
    });
    expect(ends).toEqual([]);
    expect(reads).toBe(20);
  });

  it("says how much of what it needs it has in place of the steps", async () => {
    const [update] = (await follow([{ detail: "62%", amount: [62, 100] }]))
      .updates;
    expect(update.amount).toEqual({ done: 62, total: 100 });
    expect(update.steps).toBeUndefined();
  });

  it("stops following what has no date", async () => {
    const { ends } = await follow([{ detail: "1 of 3 approvals" }], {
      atMost: -1,
    });
    expect(ends).toEqual(["stopped: Stopped following. 1 of 3 approvals"]);
  });
});
