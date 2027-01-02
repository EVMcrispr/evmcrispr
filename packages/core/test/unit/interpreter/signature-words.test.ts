import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter, ModuleRegistry } from "../../../src";

/** Rules S32 and S33: the token of an amount, and the words of a call. */

const ME = "0x1111111111111111111111111111111111111111";
const YOU = "0x2222222222222222222222222222222222222222";

async function run(source: string): Promise<string[]> {
  const printed: string[] = [];
  await new Interpreter(new ModuleRegistry(), {
    account: ME,
    onOutput: (text) => printed.push(text),
  }).interpret(source);
  return printed;
}
const problems = async (source: string) =>
  (await createEvml().workspace().getFullDiagnostics(source))
    .filter((d) => d.severity !== "warning")
    .map((d) => d.message);

/** It does not run, and the editor says so before. */
async function wrong(source: string, why: RegExp) {
  await expect(run(source)).rejects.toThrow(why);
  expect((await problems(source)).join("\n")).toMatch(why);
}

describe("the token of an amount", () => {
  it("changes nothing that a definition does", async () => {
    const script = `def pay [
  amount!: uint256 of $token! = 7  # how much
  token!: address = ${YOU}
  --fee: number of $v::{asset()(address)} = 1
  --v: address = ${YOU}
] (
  print $amount! " " $fee
)
pay
pay 3 --fee 2`;
    expect(await run(script)).toEqual(["7 1", "3 2"]);
    expect(await problems(script)).toEqual([]);
  });

  it("is of a number", () =>
    wrong(
      "def pay [to: address of $token  token: address] (\n  print $to\n)",
      /only a number is an amount of a token/,
    ));

  it("is marked when it is live", async () => {
    const script =
      "def pay [n: uint256 of $token  token!: address] (\n  print $n\n)";
    expect((await problems(script)).join()).toMatch(/\$token was assigned as/);
  });
});

describe("a word before a parameter", () => {
  const PAY = `def pay [amount: number  to who: address] (
  print $amount " " $who
)
`;

  it("is part of the call", async () => {
    expect(await run(`${PAY}pay 5 to ${YOU}`)).toEqual([`5 ${YOU}`]);
    expect(await problems(`${PAY}pay 5 to ${YOU}`)).toEqual([]);
  });

  it("is that word, and is written", async () => {
    await wrong(`${PAY}pay 5 for ${YOU}`, /"to", got "for"/);
    await expect(run(`${PAY}pay 5 ${YOU}`)).rejects.toThrow(/expects 3/);
    expect(await problems(`${PAY}pay 5 ${YOU}`)).not.toEqual([]);
  });

  it("is checked once in a command of a module", async () => {
    const script = `def module m (\n${PAY})\nm:pay 5 for ${YOU}`;
    await expect(run(script)).rejects.toThrow(/"to", got "for"/);
    expect(await problems(script)).toHaveLength(1);
  });

  it("is no name of the body", async () => {
    expect(
      await run(
        `set $to 3\ndef pay [to who: address] (\n  print $to\n)\npay to ${YOU}`,
      ),
    ).toEqual(["3"]);
  });

  it("may be `of`", async () => {
    const script =
      "def pay [n: number  of what: number] (\n  print $n $what\n)\npay 5 of 6";
    expect(await run(script)).toEqual(["56"]);
  });

  it("is the same between quotes", async () => {
    const script =
      'def pay "$n: number $to: keyword $who: number" (\n  print $n $who\n)\n';
    expect(await run(`${script}pay 5 to 6`)).toEqual(["56"]);
    await expect(run(`${script}pay 5 for 6`)).rejects.toThrow(/"to"/);
  });

  it("is always written, so it has no default and no option", async () => {
    for (const item of ["to who: address = @me", "to --who: address = @me"])
      expect(await problems(`def pay [${item}] (\n  print 1\n)`)).not.toEqual(
        [],
      );
  });

  it("is only for commands", () =>
    wrong("def @pay [to who: number] number $who", /only for commands/));
});

describe("a type that does not exist", () => {
  it("is an error", async () => {
    for (const type of ["nonsense", "uint265", "nonsense[]", "(uint8,foo)"])
      await wrong(`def @a [x: ${type}] number 1`, /there is no type/);
    await wrong("def @a [] nonsense 1", /there is no type "nonsense"/);
    await wrong("def a [x: uint256[]  --y: foo = 1] (\n)", /no type "foo"/);
  });

  it("may be one of a module", async () => {
    const script = "def a [x: chain  y: (address,uint8[2])[]  z: record] (\n)";
    expect(await problems(script)).toEqual([]);
    await run(script);
  });
});
