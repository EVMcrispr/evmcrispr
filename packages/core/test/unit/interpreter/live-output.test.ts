import "../../setup";
import { describe, expect, it } from "bun:test";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  Module,
  type ModuleContext,
  Num,
} from "@evmcrispr/sdk";
import type { SmartBatchAction } from "@evmcrispr/sdk/host";
import { getSmartCompileContext, smartRead } from "@evmcrispr/sdk/onchain";
import { createEvml, Interpreter } from "../../../src";

const C = "0x2222222222222222222222222222222222222222";

/** A command that gives what it reads: live in a smart block. */
class Maker extends Module {
  constructor(context: ModuleContext) {
    super(
      {
        name: "maker",
        commands: {
          make: defineCommand({
            name: "make",
            args: [],
            outputs: [{ name: "made", type: "number" }],
            async run(module, _, { output }) {
              output(
                "made",
                getSmartCompileContext(module)
                  ? smartRead(module, C, "n() view returns (uint256)", [])
                  : Num.fromBigInt(7n),
              );
              return [encodeAction(C, "made()", [])];
            },
          }),
          take: defineCommand({
            name: "take",
            args: [{ name: "amount", type: ["command", "number"] }],
            outputs: [
              {
                name: "made",
                type: "number",
                live: { arg: "amount", is: "max" },
              },
            ],
            async run(module, { amount }, { output }) {
              output(
                "made",
                amount === "max" && getSmartCompileContext(module)
                  ? smartRead(module, C, "n() view returns (uint256)", [])
                  : Num.fromBigInt(7n),
              );
              return [encodeAction(C, "made()", [])];
            },
          }),
          refuse: defineCommand({
            name: "refuse",
            args: [],
            outputs: [{ name: "made", type: "number" }],
            async run() {
              throw new ErrorException("refused");
            },
          }),
          fixed: defineCommand({
            name: "fixed",
            args: [],
            outputs: [{ name: "made", type: "number" }],
            async run(_module, _, { output }) {
              output("made", Num.fromBigInt(7n));
              return [encodeAction(C, "made()", [])];
            },
          }),
        },
        helpers: {},
        helperReturnTypes: {},
        helperHasArgs: {},
        helperArgDefs: {},
      },
      context,
    );
  }
}
const host = () => {
  const evml = createEvml();
  evml.use({ name: "maker", load: async () => ({ default: Maker }) });
  return evml;
};
const run = async (script: string) =>
  new Interpreter(host().registry, {
    account: "0x1111111111111111111111111111111111111111",
  }).interpret(`load maker\n${script}`);
const said = async (script: string) =>
  (await host().workspace().getFullDiagnostics(`load maker\n${script}`))
    .filter(({ severity }) => severity !== "info")
    .map(({ code, message }) => `${code}: ${message}`);
const smart = (body: string) => `batch !(\n${body}\n)`;
const use = (name: string) => `  exec ${C} "g(uint256)" ${name}`;

/** The run and the editor refuse it with the same words. */
async function refused(script: string, message: RegExp) {
  await expect(run(script)).rejects.toThrow(message);
  expect((await said(script)).join("\n")).toMatch(message);
}

describe("=> [$name!] of a command in a smart block", () => {
  it("names what it computes on-chain, for the lines after it", async () => {
    const script = smart(`  maker:make => [$made!]\n${use("$made!")}`);
    expect(await said(script)).toEqual([]);
    const [batch] = (await run(script)) as [SmartBatchAction];
    const last = batch.plan.steps.at(-1)!;
    expect(last.kind === "composable" && last.dynamicFields).toEqual(["arg1"]);
  });

  it("keeps the value it had at that line", async () => {
    const [batch] = (await run(
      smart(`  maker:make => [$made!]\n${use("$made!")}\n${use("$made!")}`),
    )) as [SmartBatchAction];
    // One snapshot, and its command and the two calls.
    expect(batch.plan.steps.map(({ label }) => label)).toEqual([
      "snapshot runtime value",
      "maker:make",
      "exec",
      "exec",
    ]);
  });

  it("is written with its `!`", async () => {
    await expect(run(smart("  maker:make => [$made]"))).rejects.toThrow(
      "$made is live here, as it is known when the block runs: write $made!",
    );
  });

  it("is asked for its `!` by the editor too, where an argument decides", async () => {
    await refused(
      smart("  maker:take max => [$made]"),
      /\$made is live here, .* write \$made!/,
    );
    for (const script of [
      smart("  maker:take max => [$made!]"),
      smart("  maker:take max => [_]"),
      smart("  maker:take 5 => [$made]"),
      "maker:take max => [$made]",
    ]) {
      expect(await said(script)).toEqual([]);
      await run(script);
    }
  });

  it("takes a fixed value too, and `$name` stays for one", async () => {
    for (const name of ["$made", "$made!"]) {
      const script = smart(`  maker:fixed => [${name}]\n${use(name)}`);
      expect(await said(script)).toEqual([]);
      expect(await run(script)).toHaveLength(1);
    }
  });

  it("exists only in the smart block", async () => {
    await refused("maker:make => [$made!]", /only in a smart block/);
    await refused(
      `${smart("  maker:make => [$made!]")}\n${smart(use("$made!"))}`,
      /\$made! is not assigned/,
    );
    await refused(
      smart(
        `  if @bool!(${C}::!{ok()(bool)} == true) (\n    maker:make => [$made!]\n  )\n${use("$made!")}`,
      ),
      /\$made! is not assigned/,
    );
  });

  it("does not replace a variable from outside the block", async () => {
    await refused(
      `set $made 1\n${smart("  maker:make => [$made!]")}`,
      /\$made and \$made! are one variable/,
    );
  });

  it("has no value once a line that names it is refused", async () => {
    await expect(
      run(
        smart(
          `  maker:make => [$made!]\n  maker:refuse => [$made!] =?!> $no\n${use("$made!")}`,
        ),
      ),
    ).rejects.toThrow(/made/);
  });

  it("is not seen after the block, which the editor says too", async () => {
    await refused(
      `${smart("  maker:make => [$made!]")}\n${use("$made").trim()}`,
      /\$made/,
    );
  });

  it("leaves a fixed name a variable of the script for a definition", async () => {
    const script = (line: string) =>
      `def reads "" (\n${use("$made")}\n)\ndef other "$made: number" (\n${use("$made")}\n)\n${line}\nreads`;
    expect(await said(script("maker:fixed => [$made]"))).toEqual(
      await said(script("set $made 7")),
    );
  });
});
