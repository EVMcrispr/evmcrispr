import { describe, expect, it } from "bun:test";
import { defineHelper, Module, type ModuleContext, text } from "@evmcrispr/sdk";
import { createEvml, Interpreter } from "../../../src";

/** Rule S31: `@x` from `def @x!`. */

const ME = "0x1111111111111111111111111111111111111111";

/** A module whose helper is a name off-chain and a number on-chain. */
class Stub extends Module {
  constructor(context: ModuleContext) {
    super(
      {
        name: "stub",
        commands: {},
        helpers: {
          state: defineHelper({
            name: "state",
            facesDiffer: "off-chain it is a name, and on-chain a number",
            args: [],
            run: async () => text("Active"),
          }),
          "state!": defineHelper({
            name: "state",
            args: [],
            run: async () => text("Active"),
          }),
        },
      },
      context,
    );
  }
}

const tag = () =>
  createEvml().use({
    name: "stub",
    load: async () => ({ default: Stub }) as never,
  });

async function run(source: string): Promise<string[]> {
  const printed: string[] = [];
  await new Interpreter(tag().registry, {
    account: ME,
    onOutput: (text) => printed.push(text),
  }).interpret(source);
  return printed;
}
const problems = async (source: string) =>
  (await tag().workspace().getFullDiagnostics(source)).map((d) => d.message);

const DOUBLE = "def @double! [x!: number] number @calc!($x! * 2)";

describe("@x from def @x!", () => {
  it("is the body without its `!`", async () => {
    expect(await run(`${DOUBLE}\nprint @double(21)`)).toEqual(["42"]);
    expect(await run(`${DOUBLE}\nprint @double(x:21)`)).toEqual(["42"]);
  });

  it("goes through the definitions that its body calls", async () => {
    const quad = "def @quad! [x!: number] number @double!(@double!($x!))";
    expect(await run(`${DOUBLE}\n${quad}\nprint @quad(3)`)).toEqual(["12"]);
  });

  it("has the defaults and the types of the definition", async () => {
    const share =
      "def @share! [n!: number  rate: uint8 = 50] number @calc!($n! * $rate // 100)";
    expect(await run(`${share}\nprint @share(10) @share(10 10)`)).toEqual([
      "51",
    ]);
    await expect(run(`${share}\nprint @share(10 300)`)).rejects.toThrow(
      /uint8/,
    );
  });

  it("comes after `def @x`, in any order", async () => {
    const plain = "def @double [x: number] number 7";
    expect(await run(`${DOUBLE}\n${plain}\nprint @double(1)`)).toEqual(["7"]);
    expect(await run(`${plain}\n${DOUBLE}\nprint @double(1)`)).toEqual(["7"]);
  });

  it("comes after the helpers of std", async () => {
    const num = "def @num! [x!: number] number @calc!($x! * 2)";
    expect(await run(`${num}\nprint @num(1 + 1)`)).toEqual(["2"]);
  });

  it("is a helper of a module, and is found in it", async () => {
    const module = `def module tools (\n  ${DOUBLE}\n  def @six [] number @double(3)\n)`;
    expect(await run(`${module}\nprint @tools:double(4)`)).toEqual(["8"]);
    expect(await run(`${module}\nprint @tools:six()`)).toEqual(["6"]);
  });

  it("is refused when a helper of the body means something else", async () => {
    const live = "load stub\ndef @s! [] string @stub:state!()\nprint @s()";
    await expect(run(live)).rejects.toThrow(/a name, and on-chain a number/);
    expect((await problems(live)).join()).toMatch(/a name, and on-chain/);
  });

  it("of a module comes first in it, but after std", async () => {
    const script = `def @y [x: number] number 7
def module n (
  def @y! [x!: number] number @calc!($x! + 100)
  def @a [] number @y(1)
  def @b! [x!: number] number @y!($x!)
  def @num! [x!: number] number 9
  def @c [] number @num(1)
)
print @n:a() " " @n:b(2) " " @n:c() " " @n:num(1) " " @y(1)`;
    expect(await run(script)).toEqual(["101 102 1 9 7"]);
    const imported = `def module n (
  def @state! [x!: number] number @calc!($x! + 100)
  def @a [] number @state(1)
)
load stub [@state]
print @n:a() " " @state()`;
    expect(await run(imported)).toEqual(["101 Active"]);
  });

  it("does not exist without the definition", async () => {
    await expect(run("print @double(1)")).rejects.toThrow(/not found/);
  });

  it("is refused when a helper of the body has no plain form", async () => {
    const none = "def @a! [x!: number] number @missing!($x!)";
    await expect(run(`${none}\nprint @a(1)`)).rejects.toThrow(
      /@missing! .*without `!`/,
    );
    expect((await problems(`${none}\nprint @a(1)`)).join()).toMatch(/missing/);
  });

  it("is known before the script runs", async () => {
    expect(await problems(`${DOUBLE}\nprint @double(1)`)).toEqual([]);
    expect((await problems("print @double(1)")).join()).toMatch(
      /does not exist/,
    );
  });

  it("is refused where a live value is given", async () => {
    await expect(
      run(`${DOUBLE}\nassert @double(${ME}::!{a()(uint256)}) == 2`),
    ).rejects.toThrow();
  });
});
