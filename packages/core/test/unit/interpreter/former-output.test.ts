import "../../setup";
import { describe, expect, it } from "bun:test";
import { defineCommand, Module, type ModuleContext, Num } from "@evmcrispr/sdk";
import { createEvml, Interpreter } from "../../../src";

/** Commands whose output was their first argument. Each gives how many
 *  arguments it got, so a test sees what was read as one. */
const given = { rest: true, optional: false } as const;
class Formerly extends Module {
  constructor(context: ModuleContext) {
    super(
      {
        name: "formerly",
        commands: {
          make: defineCommand({
            name: "make",
            args: [
              { name: "what", type: "any" },
              { name: "more", type: "any", ...given },
            ],
            outputs: [{ name: "made", type: "number" }],
            outputWasFirst: true,
            async run(_, { more }, { output }) {
              output("made", Num.fromBigInt(BigInt(more?.length ?? 0) + 1n));
            },
          }),
          note: defineCommand({
            name: "note",
            args: [{ name: "text", type: "string", optional: true }],
            opts: [{ name: "file", type: "string" }],
            outputs: [{ name: "signed", type: "string" }],
            outputWasFirst: (rest, has) => rest > 0 || has("file"),
            async run(_, { text }, { output, opts }) {
              output("signed", text ?? opts.file ?? "nothing");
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
  evml.use({ name: "formerly", load: async () => ({ default: Formerly }) });
  return evml;
};
async function run(script: string): Promise<string[]> {
  const printed: string[] = [];
  await new Interpreter(host().registry, {
    account: "0x1111111111111111111111111111111111111111",
    onOutput: (text) => printed.push(text),
  }).interpret(`load formerly\n${script}`);
  return printed;
}
const said = async (script: string) =>
  (await host().workspace().getFullDiagnostics(`load formerly\n${script}`))
    .filter(({ severity }) => severity !== "info")
    .map(({ code, severity, message }) => ({ code, severity, message }));

describe("an output that was the first argument", () => {
  it("is still read, and the editor says how it is written now", async () => {
    const script = "formerly:make $n 1 2 3\nprint $n";
    expect(await run(script)).toEqual(["3"]);
    expect(await said(script)).toEqual([
      {
        code: "deprecated-output",
        severity: "warning",
        message:
          "What formerly:make gives is named after the line now: write `=> [$n]` at its end",
      },
    ]);
  });

  it("is an input with the names at the end", async () => {
    const script = "set $x 7\nformerly:make $x 2 => [$n]\nprint $n";
    expect(await run(script)).toEqual(["2"]);
    expect(await said(script)).toEqual([]);
    expect(await run("set $x 7\nformerly:make $x 2 => [_]\nprint $x")).toEqual([
      "7",
    ]);
  });

  it("is an input when the line makes sense only so", async () => {
    const script = "set $x 7\nformerly:make $x\nprint $x";
    expect(await run(script)).toEqual(["7"]);
    expect(await said(script)).toEqual([]);
    const note = 'set $x "hi"\nformerly:note $x\nprint $x';
    expect(await run(note)).toEqual(["hi"]);
  });

  it("is what an option makes of it", async () => {
    expect(await run("formerly:note $x --file abc\nprint $x")).toEqual(["abc"]);
  });

  it("is refused together with the names at the end", async () => {
    const script = 'formerly:note $x "hi" => [$y]';
    const message = /named twice: keep `=> \[\$y\]` and remove \$x/;
    await expect(run(script)).rejects.toThrow(message);
    expect((await said(script)).map((d) => d.message).join()).toMatch(message);
  });

  it("more names than it gives are refused in the editor too", async () => {
    expect(await said("formerly:note => [$a $b]")).toMatchObject([
      {
        code: "outputs",
        message: "note gives 1 value, and `=>` names 2",
      },
    ]);
  });
});
