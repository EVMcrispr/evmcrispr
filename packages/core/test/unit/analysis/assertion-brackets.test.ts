import { describe, expect, it } from "bun:test";
import { createEvml } from "../../../src";

const target = "0x1111111111111111111111111111111111111111";
const check = async (script: string) =>
  await createEvml().workspace().getFullDiagnostics(script);

describe("assert [ ... ]", () => {
  it("accepts a condition", async () => {
    for (const script of [
      "assert [1 == 1]",
      'assert [== == "=="] "a message"',
      "assert [[< > =] == [< > =]]",
      `assert [${target}::!{f()(uint256)} > 1 and not ${target}::!{b()(bool)}]`,
      "assert [1 ~= 2] --delta 1",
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
      ["assert [1 == 1] --delta 1", "--delta requires the ~= operator"],
      ["assert [$x == 1]", "Variable $x is not defined"],
    ]) {
      const [found, ...others] = await check(script);
      expect(others).toEqual([]);
      expect(found).toMatchObject({ severity: "error" });
      expect(found.message).toStartWith(message);
    }
  });

  it("offers to put an older comparison in brackets", async () => {
    for (const [before, after] of [
      [
        `assert ${target}::!{f(uint256)(uint256) 3} >= 10 "low"`,
        `assert [${target}::!{f(uint256)(uint256) 3} >= 10] "low"`,
      ],
      ["assert [1 2] == [1 2]", "assert [[1 2] == [1 2]]"],
      ["assert 1 ~= 2 --delta 1", "assert [1 ~= 2] --delta 1"],
    ]) {
      const [found, ...others] = await check(before);
      expect(others).toEqual([]);
      expect(found).toMatchObject({
        severity: "warning",
        code: "assertion-without-brackets",
        col: 7,
      });
      let text = before;
      for (const e of [...found.fix!.edits].reverse())
        text = text.slice(0, e.col) + e.text + text.slice(e.endCol);
      expect(text).toBe(after);
      expect(await check(after)).toEqual([]);
    }
  });
});
