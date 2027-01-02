import { describe, expect, it } from "bun:test";
import { Interpreter, ModuleRegistry } from "../../../src";

const account = "0x1111111111111111111111111111111111111111";

async function printed(script: string): Promise<string[]> {
  const out: string[] = [];
  const interpreter = new Interpreter(new ModuleRegistry(), {
    account,
    onOutput: (text) => out.push(text),
  });
  await interpreter.interpret(script, async () => ({}) as any);
  return out;
}

const add = 'def @f "$x: number $y: number -> number" @num($x + $y)';

const compile = async (script: string) => {
  const actions = await new Interpreter(new ModuleRegistry(), {
    account,
  }).interpret(script);
  return actions.map((action) => {
    if ("type" in action || !action.data)
      throw new Error("Expected an assertion transaction");
    return action.data;
  });
};

describe("on-chain definitions", () => {
  const flag = `${account}::!{flag()(bool)}`;
  for (const arg of ["true", flag])
    it(`refuses ${arg} for a numeric parameter even when unused`, async () => {
      await expect(
        compile(
          `def @f! [x!: number] bool ${flag}\nassert [@f!(${arg}) == true]`,
        ),
      ).rejects.toThrow(/<x> must be a number/);
    });

  it("checks a numeric result independently of the comparison", async () => {
    await expect(
      compile(`def @f! [] number ${flag}\nassert [@f!() == true]`),
    ).rejects.toThrow(/result of @f! must be a number/);
  });

  it("preserves signed numbers through both sides of the signature", async () => {
    const read = `${account}::!{delta()(int256)}`;
    expect(
      await compile(
        `def @f! [x!: number] number $x!\nassert [@f!(${read}) < 0]`,
      ),
    ).toEqual(await compile(`assert [${read} < 0]`));
  });

  it("reads a default in script scope and explicit arguments in caller scope", async () => {
    const read = `${account}::!{n()(uint256)}`;
    const actual = await compile(`set $rate 2
def @fee! [x!: uint256 by: uint256 = $rate] uint256 @calc!($x! * $by)
def check [rate: uint256] (
  assert [@fee!(${read}) == 6]
  assert [@fee!(${read} $rate) == 10]
)
set $rate 3
check 5`);
    expect(actual).toEqual(
      await compile(`assert [@calc!(${read} * 3) == 6]
assert [@calc!(${read} * 5) == 10]`),
    );
  });
});

describe("calls of definitions beside each other", () => {
  it("each read their own parameters", async () => {
    expect(
      await printed(
        `${add}\nprint @f(1 10) " " @f(1 2) " " @num(@f(1 5) + @f(2 5))`,
      ),
    ).toEqual(["11 3 13"]);
  });

  it("each read their own, also from a module", async () => {
    expect(
      await printed(
        `def module m (\n  ${add}\n)\nprint @m:f(1 10) " " @m:f(1 2)`,
      ),
    ).toEqual(["11 3"]);
  });
});
