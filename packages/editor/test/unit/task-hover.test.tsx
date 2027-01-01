import { describe, expect, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";
import { renderToStaticMarkup } from "react-dom/server";
import { type ShownRun, TaskHover, tasksAt } from "../../src/console/TaskHover";

const script = "load cow\ncow:sell 1 a for b => [$order]\nwait for $order";
const box = (id: string, line: number, more: Partial<Entry> = {}): Entry => ({
  id,
  title: `Sell ${id}`,
  state: "done",
  severity: "info",
  permanent: true,
  of: { line, col: 0 },
  ...more,
});
const run = (entries: Entry[], more: Partial<ShownRun> = {}): ShownRun => ({
  script,
  entries,
  ...more,
});
const onVariable = { line: 3, col: 10 };

describe("The tasks a hover shows", () => {
  it("are the boxes of the command, in the order they started", () => {
    const given = [box("a", 2), box("x", 3), box("b", 2)];
    expect(tasksAt(run(given), script, onVariable).map((e) => e.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("are none once the script is another than the run's", () => {
    expect(tasksAt(run([box("a", 2)]), `${script} `, onVariable)).toEqual([]);
    expect(tasksAt(undefined, script, onVariable)).toEqual([]);
  });
});

describe("The card of a hover", () => {
  const html = (entries: Entry[], selected?: string, more = {}) =>
    renderToStaticMarkup(
      <TaskHover
        run={run(entries, more)}
        entries={entries}
        selected={selected}
        onSelect={() => {}}
      />,
    );

  it("opens on the last one, with its place only when there are several", () => {
    const one = html([box("a", 2)]);
    expect(one).toContain("Sell a");
    expect(one).not.toContain(" of ");
    const many = html([box("a", 2), box("b", 2), box("c", 2)]);
    expect(many).toContain("Sell c");
    expect(many).toContain("3 of 3");
  });

  it("stays on the one that was chosen while others start", () => {
    const many = html([box("a", 2), box("b", 2), box("c", 2)], "b");
    expect(many).toContain("Sell b");
    expect(many).toContain("2 of 3");
  });

  it("says when the run ended and how it ran, and not of one going on", () => {
    const entries = [box("a", 2)];
    expect(html(entries, undefined, { endedAt: 0, mode: "simulated" })).toMatch(
      /Simulated run.*ended/,
    );
    expect(html(entries)).not.toContain("ended");
  });
});
