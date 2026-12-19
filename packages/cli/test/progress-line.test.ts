import { describe, expect, it } from "bun:test";

import type { Entry } from "@evmcrispr/sdk/host";
import { progressLine } from "../src/lib/progress-line";

const busy = (over: Partial<Entry>): Entry => ({
  id: "busy",
  title: "Working",
  state: "active",
  severity: "info",
  permanent: false,
  ...over,
});
const terminal = (over: { isTTY?: boolean; columns?: number } = {}) => {
  const written: string[] = [];
  return {
    written,
    line: progressLine({
      isTTY: true,
      columns: 40,
      write: (text) => written.push(text),
      ...over,
    }),
  };
};
const CLEAR = "\r\u001b[2K";

describe("progressLine", () => {
  it("redraws one line in place and takes it away at the end", () => {
    const { written, line } = terminal();
    line.onEntry(
      busy({
        title: "Fetching",
        amount: { done: 0, total: 8e6, unit: "bytes" },
      }),
    );
    line.onEntry(
      busy({
        title: "Fetching",
        amount: { done: 2e6, total: 8e6, unit: "bytes" },
      }),
    );
    line.onEntry(busy({ state: "done" }));
    expect(written).toEqual([
      "Fetching… 0.0 / 8.0 MB",
      CLEAR,
      "Fetching… 2.0 / 8.0 MB",
      CLEAR,
    ]);
  });

  it("prints above the line, not on it", () => {
    const { written, line } = terminal();
    line.onEntry(busy({ title: "Proving" }));
    line.print(() => written.push("a log line\n"));
    expect(written).toEqual(["Proving…", CLEAR, "a log line\n", "Proving…"]);
  });

  it("is not for what stays in the console", () => {
    const { written, line } = terminal();
    line.onEntry(busy({ permanent: true }));
    expect(written).toEqual([]);
  });

  it("writes nothing when it is not a terminal", () => {
    const { written, line } = terminal({ isTTY: false });
    line.onEntry(busy({ title: "Proving" }));
    line.print(() => written.push("a log line\n"));
    line.onEntry(busy({ state: "done" }));
    expect(written).toEqual(["a log line\n"]);
  });

  it("stays on one line, with no control character of what a script names", () => {
    const { written, line } = terminal({ columns: 20 });
    line.onEntry(
      busy({
        title: "Fetching \u001b[31mhttps://x.test/\na/very/long/path",
        amount: { done: 1, total: 2 },
      }),
    );
    expect(written).toHaveLength(1);
    expect(written[0]).not.toMatch(/\p{C}/u);
    expect(written[0].length).toBeLessThan(20);
    expect(written[0]).toEndWith("… 1 / 2");
  });
});
