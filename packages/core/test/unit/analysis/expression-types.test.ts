import { describe, expect, it } from "bun:test";
import { createEvml } from "../../../src";

const target = "0x1111111111111111111111111111111111111111";
const mismatches = async (script: string) =>
  (await createEvml().workspace().getFullDiagnostics(script)).filter(
    (d) => d.code === "type-mismatch",
  );
const messages = async (script: string) =>
  (await mismatches(script)).map((d) => d.message);

describe("expressions that fail whatever their values are", () => {
  it("marks a comparison of two kinds, and says what to write", async () => {
    const script = 'set $a 1\nset $x @bool($a > 0 and "2" == 2)';
    const [issue, ...others] = await mismatches(script);
    expect(others).toEqual([]);
    expect(issue.severity).toBe("error");
    expect(issue.message).toBe(
      "Cannot compare a string with a non-string value: convert the text with `@num(...)`",
    );
    const line = script.split("\n")[issue.line - 1];
    expect(line.slice(issue.col, issue.endCol)).toBe('"2" == 2');
  });

  it("reports a tolerance that the assertion cannot use", async () => {
    const price = `${target}::!{price()(uint256)}`;
    for (const comparison of [
      `[${price} >= 5]`,
      `[${price} "==" 5]`,
      `${price} >= 5`,
      `${price} "==" 5`,
      `${target}::!{ready()(bool)}`,
    ]) {
      expect(await messages(`assert ${comparison} --delta 1`)).toContain(
        "--delta requires the ~= operator",
      );
    }
    expect(await messages(`assert [${price} ~= 5] --delta 1`)).toEqual([]);
    expect(
      await messages(`set $op "~="\nassert ${price} $op 5 --delta 1`),
    ).toEqual([]);
  });

  it("knows a variable by every value the script gives it", async () => {
    expect(
      await messages('set $x "a"\nset $y $x\nprint @bool($y > 1)'),
    ).toHaveLength(1);
    // One of the two values can be compared.
    expect(await messages('set $x "a"\nset $x 2\nprint @bool($x > 1)')).toEqual(
      [],
    );
    // Set to itself, or from an unknown value.
    expect(await messages("set $x $x\nprint @bool($x > true)")).toEqual([]);
    expect(
      await messages("loop $x of [1 2] (\n  print @bool($x == true)\n)"),
    ).toEqual([]);
    // A def may set a variable of the same name.
    expect(
      await messages(
        'set $x "a"\ndef cmd "$x: number" (\n  print @bool($x > 1)\n)\nprint @bool($x > 1)',
      ),
    ).toEqual([]);
  });

  it("knows helpers and calls by what they return", async () => {
    expect(await messages("print @bool(@num(1 + 1) == true)")).toHaveLength(1);
    expect(await messages("print @bool(@me == 5)")).toHaveLength(1);
    for (const [type, value] of [
      ["uint256", "true"],
      ["bool", "1"],
      ["address", "5"],
    ])
      expect(
        await messages(`assert [${target}::!{f()(${type})} == ${value}]`),
        type,
      ).toHaveLength(1);
    for (const [type, value] of [
      ["uint256", "5"],
      ["bool", "true"],
      ["address", target],
      ["bytes4", "0x12345678"],
      ["uint256[]", "true"],
      ["uint256,bool", "true"],
    ])
      expect(
        await messages(`assert [${target}::!{f()(${type})} == ${value}]`),
        type,
      ).toEqual([]);
  });

  it("asks for a boolean where there is a condition", async () => {
    for (const script of [
      "set $n 1\nif $n (\n  print 1\n)",
      "set $n 1\nloop until $n (\n  print 1\n)",
      "print @bool(1 and true)",
      "print @bool(not 0)",
      "print @bool(5)",
      'print @bool("hello")',
      "print @ifElse(1 ? 2 : 3)",
      "print @num(true + 1)",
    ])
      expect(await messages(script), script).toHaveLength(1);
    for (const script of [
      "set $n 1\nif @bool($n > 0) (\n  print 1\n)",
      "set $ok true\nif $ok (\n  print 1\n)",
      'print @bool("true")',
      'set $x "true"\nprint @bool($x)',
      "print @ifElse(1 > 0 ? 2 : 3)",
      "print @bool(not (1 > 2) and (true or false))",
    ])
      expect(await messages(script), script).toEqual([]);
  });

  it("leaves an unfinished expression alone", async () => {
    for (const script of ["print @bool(1 ==)", "print @bool((1 > 2)"])
      expect(await messages(script), script).toEqual([]);
  });
});

it("treats a quoted odd number of hex digits as text, like the interpreter", async () => {
  expect(await messages('set $x "0x1"\nprint @bool($x == "hello")')).toEqual(
    [],
  );
  expect(await messages('print @bool("0x1" == 0x01)')).toHaveLength(1);
  expect(await messages('print @bool("0x01" == 0x01)')).toEqual([]);
});
