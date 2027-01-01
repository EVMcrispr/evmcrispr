import { describe, expect, it } from "bun:test";
import { text } from "@evmcrispr/sdk";
import "../../setup.js";

import {
  defineCommand,
  defineHelper,
  defineModule,
  phrase,
  tokenAmount,
  tokenSymbol,
} from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import { createEvml } from "../../../src/evml/tag";

const TOKEN = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const LETTER = '{\n  "a": "<b>*x*</b> [y](http://e.vil)"\n}\n';

/** Asks the chain for the symbol, and is answered later. */
const slowly = (module: any) => {
  module.getClient = async () => ({
    readContract: async ({ functionName }: { functionName: string }) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return functionName === "decimals" ? 6 : "USDC";
    },
  });
};

const noteHelper = defineHelper({
  name: "noted",
  description: "says what it does",
  returnType: "string",
  args: [],
  async run(module, _args, { report }) {
    slowly(module);
    report.note(phrase("Read $token", { token: tokenSymbol(TOKEN) }));
    report.busy("Compiling");
    return text("done");
  },
});

const talk = defineCommand({
  name: "talk",
  description: "says all there is to say",
  args: [],
  async run(module, _args, { report }) {
    slowly(module);
    report.note(
      phrase("Holds $amount", { amount: tokenAmount(TOKEN, 5_000_000n) }),
    );
    report.warn("It is not enough");
    report.exact("Safe message", LETTER);
  },
});

const prove = defineCommand({
  name: "prove",
  description: "is busy, as is the helper in its block",
  args: [{ name: "block", type: "block", description: "block" }],
  async run(_module, { block }, { report, interpreters }) {
    report.busy("Proving", { done: 1, total: 2 });
    await interpreters.interpretNode(block);
    report.note("Proved");
  },
});

const where = defineCommand({
  name: "where",
  description: "says whether it is simulated",
  args: [],
  async run(_module, _args, { report }) {
    report.note(phrase("$simulation", { simulation: report.simulation }));
  },
});

const load = <T>(value: T) => ({ load: async () => ({ default: value }) });
const Stub = defineModule({
  name: "stub",
  commands: { talk: load(talk), prove: load(prove), where: load(where) },
  helpers: { noted: load(noteHelper) },
});

const run = async (script: string) => {
  const entries: Entry[] = [];
  const output: string[] = [];
  await createEvml()
    .use(Stub)
    .with({
      onEntry: (entry) => entries.push(entry),
      onOutput: (text) => output.push(text),
    })
    .script(`load stub\n${script}`)
    .interpret();
  const kept = entries.filter((entry) => entry.permanent);
  return { entries, kept, titles: kept.map((entry) => entry.title), output };
};

describe("what a command reports", () => {
  it("comes in the order it was said, also when it has to read a symbol", async () => {
    const { kept } = await run("stub:talk");
    expect(kept.map((e) => [e.title, e.severity, e.state])).toEqual([
      ["Holds 5 USDC", "info", "done"],
      ["It is not enough", "warning", "done"],
      ["Safe message", "info", "done"],
    ]);
  });

  it("is there before the next command begins", async () => {
    const { titles } = await run("stub:talk\nstub:where");
    expect(titles.at(-1)).toBe("false");
    expect(titles).toHaveLength(4);
  });

  it("keeps an exact text to the letter", async () => {
    const { kept } = await run("stub:talk");
    expect(kept.at(-1)?.exact).toBe(LETTER);
  });

  it("is busy with what a helper does, then with its own again", async () => {
    const { entries } = await run("stub:prove (\n  print @stub:noted()\n)");
    const busy = entries
      .filter((entry) => !entry.permanent)
      .map((entry) => entry.state === "active" && entry.title);
    expect(busy).toEqual(["Proving", "Compiling", "Proving", false]);
  });

  it("has the notes of a helper too", async () => {
    const { titles, output } = await run("print @stub:noted()");
    expect(titles).toEqual(["Read USDC"]);
    expect(output).toEqual(["done"]);
  });

  it("is said to nobody where no script runs", async () => {
    const helper = noteHelper as unknown as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const node = { type: "HelperFunctionExpression", name: "noted", args: [] };
    expect(
      await helper({ name: "stub", types: {} }, node, {
        interpretNode: async () => undefined,
        interpretNodes: async () => [],
      }),
    ).toEqual(text("done"));
  });
});
