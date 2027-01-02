import { describe, expect, it } from "bun:test";
import { createEvml } from "../../../src";

const target = "0x1111111111111111111111111111111111111111";
const check = async (script: string) =>
  await createEvml().workspace().getFullDiagnostics(script);

const fixed = (
  line: string,
  edits: readonly { col: number; endCol: number; text: string }[],
) =>
  [...edits]
    .sort((a, b) => b.col - a.col)
    .reduce((t, e) => t.slice(0, e.col) + e.text + t.slice(e.endCol), line);

describe("assert [ ... ]", () => {
  it("accepts a condition", async () => {
    for (const script of [
      "assert [1 == 1]",
      'assert [== == "=="] --because "a reason"',
      "assert [[< > =] == [< > =]]",
      `assert [${target}::!{f()(uint256)} > 1 and not ${target}::!{b()(bool)}]`,
      "assert @near(1 2 1)",
      `assert ${target}::!{b()(bool)}`,
    ])
      expect(await check(script)).toEqual([]);
  });

  it("marks what is no condition, and types that do not compare", async () => {
    for (const [script, message] of [
      ["assert []", "The brackets are empty"],
      ["set $a 3\nassert [$a>1]", "$a>1 reads as one name"],
      ["assert [1 + 1 == 2]", '"+" is arithmetic'],
      ['assert ["a" > 1]', "Cannot compare a string"],
      ["assert [1 and true]", "Each side of 'and' must be a boolean"],
      ["assert [1 ~= 1]", "~= is now a helper"],
      ["assert [$x == 1]", "Variable $x is not defined"],
    ]) {
      const [found, ...others] = await check(script);
      expect(others).toEqual([]);
      expect(found).toMatchObject({ severity: "error" });
      expect(found.message).toStartWith(message);
    }
  });

  it("offers @near! for ~= with --delta", async () => {
    const read = `${target}::!{f()(uint256)}`;
    for (const [before, after] of [
      [
        `assert ${read} ~= 5 --delta 1 "off"`,
        `assert @near!(${read} 5 1) --because "off"`,
      ],
      // Written apart, it is only said.
      [`assert ${read} ~= 5 "off" --delta 1`, undefined],
    ] as const) {
      const [found, ...others] = await check(before);
      expect(others).toEqual([]);
      expect(found).toMatchObject({
        severity: "warning",
        code: "assertion-without-brackets",
        message: "Write assert @near!($a $b <delta>)",
      });
      expect(found.fix && fixed(before, found.fix.edits)).toBe(after);
      if (after) expect(await check(after)).toEqual([]);
    }
  });

  it("offers --because for a message written by its place", async () => {
    for (const [before, after] of [
      ['assert [1 == 1] "low"', 'assert [1 == 1] --because "low"'],
      [
        `assert ${target}::!{b()(bool)} "off"`,
        `assert ${target}::!{b()(bool)} --because "off"`,
      ],
      // Only variables in the brackets, and the message in one too.
      [
        'set $a 1\nassert [$a == $a] "low"',
        'set $a 1\nassert [$a == $a] --because "low"',
      ],
    ]) {
      const [found, ...others] = await check(before);
      expect(others).toEqual([]);
      expect(found).toMatchObject({
        severity: "warning",
        code: "assertion-message",
      });
      const lines = before.split("\n");
      lines.push(fixed(lines.pop()!, found.fix!.edits));
      expect(lines.join("\n")).toBe(after);
      expect(await check(after)).toEqual([]);
    }
  });

  it("offers to put an older comparison in brackets", async () => {
    for (const [before, after] of [
      [
        `assert ${target}::!{f(uint256)(uint256) 3} >= 10 "low"`,
        `assert [${target}::!{f(uint256)(uint256) 3} >= 10] --because "low"`,
      ],
      ["assert [1 2] == [1 2]", "assert [[1 2] == [1 2]]"],
    ]) {
      const [found, ...others] = await check(before);
      expect(others).toEqual([]);
      expect(found).toMatchObject({
        severity: "warning",
        code: "assertion-without-brackets",
        col: 7,
      });
      expect(fixed(before, found.fix!.edits)).toBe(after);
      expect(await check(after)).toEqual([]);
    }
  });
});
