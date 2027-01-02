import { describe, expect, it } from "bun:test";
import { text } from "@evmcrispr/sdk";
import "../../setup.js";

import { defineCommand, defineHelper, defineModule } from "@evmcrispr/sdk";
import { createEvml } from "../../../src/evml/tag";

const slow = defineHelper({
  name: "slow",
  description: "says what it does",
  returnType: "string",
  args: [],
  async run(_module, _args, { report }) {
    report.busy("Compiling");
    return text("done");
  },
});
const work = defineCommand({
  name: "work",
  description: "works, or fails while it does",
  args: [
    { name: "input", type: "string", description: "input" },
    { name: "fails", type: "bool", description: "fails", optional: true },
  ],
  async run(_module, { fails }, { report }) {
    report.busy("Proving");
    if (fails) throw new Error("could not prove");
  },
});
const hang = defineCommand({
  name: "hang",
  description: "works for ever",
  args: [],
  async run(_module, _args, { interpreters, report }) {
    report.busy("Scanning");
    await interpreters.dispatch?.([
      { to: "0x000000000000000000000000000000000000dEaD", data: "0x" },
    ]);
  },
});
const load = <T>(value: T) => ({ load: async () => ({ default: value }) });
const Stub = defineModule({
  name: "stub",
  commands: { work: load(work), hang: load(hang) },
  helpers: { slow: load(slow) },
});

const run = async (script: string, signal?: AbortSignal) => {
  /** What a host shows as busy, or null once nothing is. */
  const seen: (string | null)[] = [];
  const logs: string[] = [];
  const failure = await createEvml()
    .use(Stub)
    .with({
      onEntry: (e) => {
        if (!e.permanent) seen.push(e.state === "active" ? e.title : null);
      },
      onLog: (line) => logs.push(line),
    })
    .script(`load stub\n${script}`)
    .interpret({
      signal,
      ...(signal ? { onAction: () => new Promise(() => {}) } : {}),
    })
    .then(
      () => undefined,
      (err: Error) => err.message,
    );
  return { seen, logs, failure };
};

describe("progress of a run", () => {
  it("a helper's is gone before its command says its own", async () => {
    expect(await run("stub:work @stub:slow()")).toEqual({
      seen: ["Compiling", null, "Proving", null],
      logs: [],
      failure: undefined,
    });
  });

  it("a line that fails leaves none behind", async () => {
    const { seen, failure } = await run("stub:work x true");
    expect(failure).toContain("could not prove");
    expect(seen).toEqual(["Proving", null]);
  });

  it("a cancelled run leaves none behind", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const { seen, failure } = await run("stub:hang", controller.signal);
    expect(failure).toBe("Execution cancelled");
    expect(seen).toEqual(["Scanning", null]);
  });
});
