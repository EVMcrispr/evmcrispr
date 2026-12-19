import { describe, expect, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";

import { followNotice } from "../src/lib/follow-notice";

const box = (id: string, state: Entry["state"], simulated = false) =>
  ({
    id,
    state,
    title: "T",
    severity: "info",
    permanent: true,
    simulated,
  }) as Entry;

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("followNotice", () => {
  it("says once that the script finished while boxes are still followed", async () => {
    const lines: string[] = [];
    const notice = followNotice((line) => lines.push(line));
    notice.onEntry(box("a", "active"));
    notice.onEntry(box("b", "active"));
    notice.onEntry(box("c", "active", true));
    notice.onLine(3);
    notice.onLine(null);
    notice.onLine(null);
    await tick();
    expect(lines).toEqual([
      "Script finished; following 2 status box(es). Press Ctrl-C to stop following.",
    ]);
  });

  it("does not follow what the script is busy with", async () => {
    const lines: string[] = [];
    const notice = followNotice((line) => lines.push(line));
    notice.onEntry({ ...box("busy", "active"), permanent: false });
    notice.onLine(null);
    await tick();
    expect(lines).toEqual([]);
  });

  it("stays quiet when no box outlives the script", async () => {
    const lines: string[] = [];
    const notice = followNotice((line) => lines.push(line));
    notice.onEntry(box("a", "active"));
    notice.onEntry(box("a", "done"));
    notice.onLine(null);
    await tick();
    expect(lines).toEqual([]);
  });

  it("does not count boxes the run ends right after its last line", async () => {
    const lines: string[] = [];
    const notice = followNotice((line) => lines.push(line));
    notice.onEntry(box("a", "active"));
    notice.onLine(null);
    // A box that does not hold ends as the run finishes.
    notice.onEntry(box("a", "done"));
    await tick();
    expect(lines).toEqual([]);
  });
});
