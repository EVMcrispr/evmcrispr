import { describe, expect, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";
import { EntryLines } from "../../../src/interpreter/entry-lines";

const entry = (over: Partial<Entry>): Entry => ({
  id: "e",
  title: "Safe tx",
  state: "active",
  severity: "info",
  permanent: true,
  ...over,
});
const printed = (...entries: Partial<Entry>[]) => {
  const lines: string[] = [];
  const writer = new EntryLines((line) => lines.push(line));
  for (const over of entries) writer.entry(entry(over));
  return lines;
};

describe("EntryLines", () => {
  it("a box gives a line each time its detail changes, and only then", () => {
    expect(
      printed(
        {},
        { detail: "1/2" },
        { detail: "1/2", steps: [{ state: "done" }] },
        { detail: "1/2", eta: { label: "Next", from: 1, until: 2 } },
        { detail: "2/2" },
        { detail: "2/2", state: "done" },
      ),
    ).toEqual(["Safe tx: 1/2", "Safe tx: 2/2"]);
  });

  it("entries do not answer for each other", () => {
    expect(printed({ id: "a", detail: "d" }, { id: "b", detail: "d" })).toEqual(
      ["Safe tx: d", "Safe tx: d"],
    );
  });

  it("a line gives its text, once", () => {
    const line = { title: "a note", state: "done" } as const;
    expect(printed(line, line)).toEqual(["a note"]);
  });

  it("a warning says it is one", () => {
    expect(
      printed({ title: "careful", state: "done", severity: "warning" }),
    ).toEqual(["Warning: careful"]);
    expect(
      printed(
        { detail: "Proposing" },
        {
          detail: "1 signature is missing",
          state: "done",
          severity: "warning",
        },
      ),
    ).toEqual([
      "Safe tx: Proposing",
      "Warning: Safe tx: 1 signature is missing",
    ]);
  });

  it("an exact text follows on lines of its own, whole", () => {
    const exact = "a\n  <b>b</b> ";
    expect(printed({ title: "Message", state: "done", exact })).toEqual([
      "Message",
      exact,
    ]);
  });

  it("a step of a list gives a line when it is done", () => {
    const list = { title: "Assertions", detail: "Checking", listed: true };
    expect(
      printed(
        { ...list, steps: [{ title: "a", state: "active" }] },
        { ...list, steps: [{ title: "a", state: "done" }] },
        {
          ...list,
          steps: [
            { title: "a", state: "done" },
            { title: "a", state: "done" },
          ],
        },
        { ...list, detail: "2 passed", state: "done" },
      ),
    ).toEqual(["Assertions: Checking", "✓ a", "✓ a", "Assertions: 2 passed"]);
  });

  it("what is not permanent gives none", () => {
    expect(
      printed(
        { permanent: false, title: "Compiling" },
        { permanent: false, title: "Compiling", state: "done" },
      ),
    ).toEqual([]);
  });
});
