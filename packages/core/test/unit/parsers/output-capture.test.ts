import "../../setup";
import { describe, expect, it } from "bun:test";
import type { CommandExpressionNode } from "@evmcrispr/sdk";
import { parseScript } from "../../../src/parsers/script";

const read = (script: string) => {
  const { ast, errors } = parseScript(script);
  return { command: ast.body[0] as CommandExpressionNode, errors };
};

describe("> ... after a command", () => {
  it("is what its outputs are captured in, and no argument", () => {
    const { command, errors } = read("cow:sell 1 $a to $b --min 3 > $order _");
    expect(errors).toEqual([]);
    expect(command.args).toHaveLength(4);
    expect(command.opts).toHaveLength(1);
    expect(command.outputCapture).toEqual(["order", null]);
  });

  it("comes after a block, inside a block too", () => {
    const { command, errors } = read("batch (\n  a:b 1 > $x\n) > $y");
    expect(errors).toEqual([]);
    expect(command.outputCapture).toEqual(["y"]);
    expect(command.args).toHaveLength(1);
    const [inner] = (
      command.args[0] as never as {
        body: CommandExpressionNode[];
      }
    ).body;
    expect(inner.outputCapture).toEqual(["x"]);
    expect(inner.args).toHaveLength(1);
  });

  it("goes with the captures of a refusal", () => {
    const { command, errors } = read(
      "wait for $order > _ $got ?!> Expired $expired",
    );
    expect(errors).toEqual([]);
    expect(command.outputCapture).toEqual([null, "got"]);
    expect(command.errorCaptures).toHaveLength(1);
  });

  it("says which names are live", () => {
    const { command, errors } = read("print 1 > $a! [_ $b]");
    expect(errors).toEqual([]);
    expect(command.outputCapture).toEqual(["a", [null, "b"]]);
    expect(command.outputLive).toEqual(["a"]);
  });

  it("is refused before an argument", () => {
    expect(read("print > $a 2").errors).toHaveLength(1);
  });

  for (const [script, said] of [
    ["print 1 > 5", "after `>` come the names"],
    ["print 1 > $a > $b", "one `>` names all that the command gives"],
    ["print 1 > $a --b 2", "the captures come after the options"],
  ])
    it(`is refused in ${script}`, () => {
      const { errors } = read(script);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(said);
      expect(errors[0]).toMatch(/^CaptureParserError\(1:\d+\)/);
    });
});
