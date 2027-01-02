import { describe, expect, it } from "bun:test";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  CONSOLE_LIMITS,
  consoleItems,
  consoleSize,
  emptyConsole,
  isLine,
  parseConsole,
  reduceConsole,
  storedConsole,
} from "../../src/console/entries";

const snap = (over: Partial<Entry>): Entry => ({
  id: "b1",
  state: "active",
  severity: "info",
  permanent: true,
  title: "T",
  detail: "d",
  simulated: false,
  ...over,
});
const line = (id: string, title: string, over: Partial<Entry> = {}): Entry => ({
  id,
  title,
  state: "done",
  severity: "info",
  permanent: true,
  ...over,
});
const named = (s: ReturnType<typeof reduceConsole>) =>
  consoleItems(s).map((e) => (e.kind === "output" ? e.text : e.entry.id));

describe("console entries", () => {
  it("keeps what was printed and the entries in order", () => {
    let s = emptyConsole;
    s = reduceConsole(s, { kind: "output", text: "hello" });
    s = reduceConsole(s, { kind: "entry", entry: snap({}) });
    s = reduceConsole(s, { kind: "entry", entry: line("l", "a note") });
    s = reduceConsole(s, { kind: "output", text: "bye" });
    expect(named(s)).toEqual(["hello", "b1", "l", "bye"]);
  });

  it("never keeps an entry that is not permanent", () => {
    const busy = snap({ id: "busy", permanent: false });
    const s = reduceConsole(emptyConsole, { kind: "entry", entry: busy });
    expect(s).toEqual(emptyConsole);
  });

  it("tells a line from a box by what it says", () => {
    expect(isLine(line("l", "a"))).toBe(true);
    expect(isLine(line("l", "a", { exact: "x" }))).toBe(true);
    expect(isLine(line("l", "a", { state: "failed" }))).toBe(true);
    expect(isLine(line("l", "a", { detail: "d" }))).toBe(false);
    expect(isLine(line("l", "a", { state: "active" }))).toBe(false);
    expect(isLine(line("l", "a", { steps: [{ state: "done" }] }))).toBe(false);
  });

  it("opens empty when it was saved in another shape", () => {
    expect(storedConsole({ slots: [], boxes: {}, live: 1 })).toBe(emptyConsole);
    expect(storedConsole(undefined)).toBe(emptyConsole);
    const s = reduceConsole(emptyConsole, { kind: "output", text: "a" });
    expect(storedConsole(s)).toBe(s);
  });

  it("updates a box in place", () => {
    let s = reduceConsole(emptyConsole, { kind: "entry", entry: snap({}) });
    s = reduceConsole(s, {
      kind: "entry",
      entry: snap({ detail: "1/4", history: ["d"] }),
    });
    const [item] = consoleItems(s);
    expect(item.kind === "entry" && item.entry.detail).toBe("1/4");
  });

  it("keeps boxes flat, in the order they opened, whatever carries them", () => {
    let s = emptyConsole;
    s = reduceConsole(s, { kind: "output", text: "first" });
    s = reduceConsole(s, {
      kind: "entry",
      entry: snap({ id: "twap", title: "TWAP" }),
    });
    s = reduceConsole(s, {
      kind: "entry",
      entry: snap({ id: "safe", title: "Safe tx" }),
    });
    // The TWAP learns its carrier: that orders endings, not the layout.
    s = reduceConsole(s, {
      kind: "entry",
      entry: snap({ id: "twap", title: "TWAP", parent: "safe" }),
    });
    expect(named(s)).toEqual(["first", "twap", "safe"]);
  });

  it("counts live boxes", () => {
    let s = reduceConsole(emptyConsole, { kind: "entry", entry: snap({}) });
    expect(s.live).toBe(1);
    s = reduceConsole(s, { kind: "entry", entry: snap({ state: "done" }) });
    expect(s.live).toBe(0);
  });

  it("ends every live box when the run dies, keeping ended ones", () => {
    let s = emptyConsole;
    s = reduceConsole(s, { kind: "entry", entry: snap({ id: "a" }) });
    s = reduceConsole(s, {
      kind: "entry",
      entry: snap({ id: "b", state: "done", detail: "Executed" }),
    });
    s = reduceConsole(s, {
      kind: "entry",
      entry: snap({ id: "c", simulated: true }),
    });
    s = reduceConsole(s, { kind: "end-live", detail: "Stopped following" });
    expect(s.live).toBe(0);
    expect(s.entries.a).toMatchObject({
      state: "stopped",
      detail: "Stopped following",
      history: ["d"],
    });
    expect(s.entries.c.state).toBe("stopped");
    expect(s.entries.b).toMatchObject({ state: "done", detail: "Executed" });
    expect(s.items).toHaveLength(3);
  });
});

describe("a live console is bounded where it grows", () => {
  const lines = (s: ReturnType<typeof reduceConsole>) =>
    consoleItems(s).flatMap((e) => (e.kind === "output" ? [e.text] : []));

  it("many small lines: the oldest go, and a marker says so", () => {
    let s = emptyConsole;
    const long = "x".repeat(1_000);
    const count = CONSOLE_LIMITS.total / 1_000 + 50;
    for (let i = 0; i < count; i++)
      s = reduceConsole(s, { kind: "output", text: `${i} ${long}` });
    expect(consoleSize(s)).toBeLessThanOrEqual(CONSOLE_LIMITS.total);
    expect(s.dropped).toBeGreaterThanOrEqual(50);
    const shown = lines(s);
    expect(shown[0]).toMatch(/earlier output dropped/i);
    expect(shown.at(-1)?.startsWith(`${count - 1} `)).toBe(true);
    expect(shown.some((text) => text.startsWith("0 "))).toBe(false);
  });

  it("one huge line is cut to the length of a line", () => {
    const s = reduceConsole(emptyConsole, {
      kind: "output",
      text: "x".repeat(CONSOLE_LIMITS.total * 2),
    });
    expect(consoleSize(s)).toBeLessThanOrEqual(CONSOLE_LIMITS.line + 100);
    expect(lines(s)[0]).toMatch(/cut$/);
  });

  it("one box with a huge history, detail, steps and links keeps a bounded part", () => {
    const s = reduceConsole(emptyConsole, {
      kind: "entry",
      entry: snap({
        title: "t".repeat(10_000),
        detail: "d".repeat(CONSOLE_LIMITS.line * 3),
        history: Array.from(
          { length: 5_000 },
          (_, i) => `${i} ${"h".repeat(50_000)}`,
        ),
        steps: Array.from({ length: 5_000 }, () => ({
          state: "done" as const,
          title: "s".repeat(50_000),
        })),
        links: Object.fromEntries(
          Array.from({ length: 500 }, (_, i) => [
            `l${i}`,
            `https://x.test/${"p".repeat(50_000)}`,
          ]),
        ),
      }),
    });
    const box = s.entries.b1;
    expect(box.title.length).toBeLessThanOrEqual(CONSOLE_LIMITS.title + 10);
    expect(box.detail!.length).toBeLessThanOrEqual(CONSOLE_LIMITS.line + 10);
    expect(box.history!.length).toBeLessThanOrEqual(CONSOLE_LIMITS.history);
    // The latest of its history is what is kept.
    expect(box.history?.at(-1)?.startsWith("4999 ")).toBe(true);
    expect(box.steps?.length).toBeLessThanOrEqual(CONSOLE_LIMITS.steps);
    expect(Object.keys(box.links ?? {}).length).toBeLessThanOrEqual(
      CONSOLE_LIMITS.links,
    );
    expect(consoleSize(s)).toBeLessThanOrEqual(CONSOLE_LIMITS.entry + 1_000);
  });

  it("boxes count toward the total: finished ones go with the oldest lines, live ones stay", () => {
    let s = reduceConsole(emptyConsole, {
      kind: "entry",
      entry: snap({ id: "live", detail: "going" }),
    });
    for (let i = 0; i < 400; i++)
      s = reduceConsole(s, {
        kind: "entry",
        entry: snap({
          id: `b${i}`,
          state: "done",
          detail: "d".repeat(CONSOLE_LIMITS.line),
        }),
      });
    expect(consoleSize(s)).toBeLessThanOrEqual(CONSOLE_LIMITS.total);
    expect(s.entries.live).toBeDefined();
    expect(s.entries.b0).toBeUndefined();
    expect(s.entries.b399).toBeDefined();
    expect(s.live).toBe(1);
    expect(s.dropped).toBeGreaterThan(0);
  });

  it("the size kept is the size there is", () => {
    let s = emptyConsole;
    s = reduceConsole(s, { kind: "output", text: "hello" });
    s = reduceConsole(s, { kind: "entry", entry: snap({}) });
    s = reduceConsole(s, { kind: "entry", entry: snap({ detail: "longer" }) });
    const { size: _, ...rest } = s;
    expect(s.size).toBe(consoleSize(rest));
  });
});

describe("parseConsole", () => {
  const made = () => {
    let s = emptyConsole;
    s = reduceConsole(s, { kind: "output", text: "hello" });
    s = reduceConsole(s, {
      kind: "entry",
      entry: snap({
        parent: "p",
        links: { tx: "https://example.org/tx/1" },
        amount: { done: 1, total: 2 },
        listed: true,
        steps: [
          { state: "done", href: "https://example.org/a" },
          { state: "pending", title: "$a == 1" },
        ],
        eta: { label: "Next", from: 1, until: 2, step: 1 },
      }),
    });
    return s;
  };
  const raw = () => structuredClone(made()) as unknown as Record<string, any>;

  it("a state made elsewhere comes back with nothing live, no link and nothing that ticks", () => {
    const parsed = parseConsole(raw(), "Not followed here");
    expect(parsed.live).toBe(0);
    expect(parsed.unverified).toBe(true);
    expect(parsed.items).toEqual(made().items);
    // Every entry of it says so, whoever draws it.
    expect(consoleItems(parsed).every((e) => e.unverified === true)).toBe(true);
    expect(consoleItems(made()).some((e) => e.unverified)).toBe(false);
    // And it stays so through anything done to it later.
    expect(
      reduceConsole(parsed, { kind: "output", text: "x" }).unverified,
    ).toBe(true);
    expect(
      reduceConsole(parsed, { kind: "entry", entry: snap({ id: "n" }) })
        .unverified,
    ).toBe(true);
    expect(parsed.entries.b1).toEqual({
      id: "b1",
      parent: "p",
      state: "stopped",
      title: "T",
      detail: "Not followed here",
      history: ["d"],
      severity: "info",
      permanent: true,
      amount: { done: 1, total: 2 },
      listed: true,
      steps: [{ state: "done" }, { state: "pending", title: "$a == 1" }],
      simulated: false,
    });
  });

  it("a label cut by this page can be read back", () => {
    const s = reduceConsole(emptyConsole, {
      kind: "entry",
      entry: snap({ steps: [{ state: "done", title: "s".repeat(9_000) }] }),
    });
    const { steps } = parseConsole(structuredClone(s), "x").entries.b1;
    expect(steps).toEqual(s.entries.b1.steps!);
  });

  it("one exported before consoles kept entries is empty", () => {
    const parsed = parseConsole({ slots: [], boxes: {}, live: 1 }, "x");
    expect(parsed).toEqual({ ...emptyConsole, size: 0, unverified: true });
  });

  it("a note keeps its length, and its exact text, here and back", () => {
    const note = line("l", "n".repeat(5_000), {
      severity: "warning",
      exact: '{ "a": [1] }\n  <b>',
    });
    const s = reduceConsole(emptyConsole, { kind: "entry", entry: note });
    expect(s.entries.l).toEqual(note);
    expect(consoleSize(s)).toBe(5_000 + 1 + note.exact!.length);
    expect(parseConsole(structuredClone(s), "x").entries.l).toEqual(note);
  });

  it("what a transaction does keeps its values, within their limits", () => {
    const says = snap({
      state: "done",
      describes: true,
      fields: [
        ["fee", "300"],
        ["data", "0".repeat(CONSOLE_LIMITS.line * 2)],
      ],
      steps: [{ state: "done", title: "$a == 1", code: true }],
    });
    const s = reduceConsole(emptyConsole, { kind: "entry", entry: says });
    const kept = s.entries.b1;
    expect(kept.fields?.[0]).toEqual(["fee", "300"]);
    expect(kept.fields?.[1][1].length).toBeLessThan(CONSOLE_LIMITS.line + 50);
    expect(consoleSize(s)).toBeGreaterThan(CONSOLE_LIMITS.line);
    const back = parseConsole(structuredClone(s), "x").entries.b1;
    expect(back.fields).toEqual(kept.fields);
    expect(back.steps).toEqual(kept.steps);
    expect(back.describes).toBe(true);
    // Its values are what it has to show, so it is a box and no line.
    expect(isLine({ ...kept, detail: undefined, steps: undefined })).toBe(
      false,
    );
  });

  it("only known fields are kept", () => {
    const state = raw();
    state.extra = 1;
    state.entries.b1.extra = 1;
    state.items[0].extra = 1;
    expect(JSON.stringify(parseConsole(state, "x"))).not.toContain("extra");
  });

  it("refuses what is not a console state, or is more than one holds", () => {
    const broken: ((s: Record<string, any>) => void)[] = [
      (s) => {
        s.items = {};
      },
      (s) => {
        s.items.push({ kind: "entry", id: "missing" });
      },
      (s) => {
        s.items.push({ kind: "entry", id: "constructor" });
      },
      (s) => {
        s.items[0].text = 1;
      },
      (s) => {
        s.items[0].text = "x".repeat(CONSOLE_LIMITS.line + 50);
      },
      (s) => {
        s.items = Array.from({ length: CONSOLE_LIMITS.items + 1 }, () => ({
          kind: "output",
          text: "",
        }));
      },
      (s) => {
        s.items = Array.from({ length: 100 }, () => ({
          kind: "output",
          text: "x".repeat(CONSOLE_LIMITS.line),
        }));
      },
      (s) => {
        s.entries.b1.history = Array.from({ length: 150 }, () =>
          "h".repeat(CONSOLE_LIMITS.line),
        );
      },
      (s) => {
        s.entries.b1.fields = [["a", "b", "c"]];
      },
      (s) => {
        s.entries.b1.fields = [["a", 1]];
      },
      (s) => {
        s.entries.b1.id = "other";
      },
      (s) => {
        s.entries.b1.state = "exploded";
      },
      (s) => {
        s.entries.b1.history = "none";
      },
      (s) => {
        s.entries.b1.amount = { done: "1" };
      },
      (s) => {
        s.entries.b1.amount = { done: -1 };
      },
      (s) => {
        s.entries.b1.amount = { done: 1, unit: "kg" };
      },
      (s) => {
        s.entries.b1.steps = Array.from({ length: 5000 }, () => ({
          state: "done",
        }));
      },
      (s) => {
        s.entries.b1.steps[0].state = "odd";
      },
      (s) => {
        s.entries.b1.parent = 7;
      },
      (s) => {
        s.entries.b1.permanent = false;
      },
      (s) => {
        s.entries.b1.severity = "fatal";
      },
      (s) => {
        s.entries.b1.exact = "x".repeat(CONSOLE_LIMITS.line + 50);
      },
    ];
    for (const breakIt of broken) {
      const state = raw();
      breakIt(state);
      expect(() => parseConsole(state, "x")).toThrow();
    }
    expect(() => parseConsole(null, "x")).toThrow();
    expect(() => parseConsole([], "x")).toThrow();
    expect(() =>
      parseConsole(
        JSON.parse('{"version":2,"items":[],"entries":{"__proto__":{}}}'),
        "x",
      ),
    ).toThrow();
  });
});
