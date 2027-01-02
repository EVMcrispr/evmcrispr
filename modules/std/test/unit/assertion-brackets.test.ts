import "../setup";
import { describe, expect, it } from "bun:test";
import { evml } from "@evmcrispr/test-utils/evml";

const A = "0x0102030405060708090a0b0c0d0e0f1011121314";
const read = (type: string) => `${A}::!{f()(${type})}`;
const run = async (script: string) =>
  (await evml.with({ account: A, chainId: 1 }).script(script).interpret()).map(
    (action) => (action as { data?: string }).data,
  );

describe("assert [ ... ]", () => {
  it("checks what is known at once, and sends nothing", async () => {
    for (const held of [
      "[1 == 1]",
      '[1 "==" 1]',
      '[== == "=="]',
      '[not == "not"]',
      "[2 > 1]",
      "[[< > =] == [< > =]]",
      "[[1 == 1] == [1 == 1]]",
      "[1 > 0 and not 2 < 1]",
      "[@bool(1 > 2) or true]",
      '[~= == "~="]',
      "[@near(5 6 1)]",
      "@near(6 5 1)",
      "[@near(5 7 1) or @near(5 7 delta:2)]",
    ])
      expect(await run(`assert ${held}`)).toEqual([]);
  });

  it("stops with the condition, or with the message", async () => {
    for (const [line, error] of [
      ["[1 > 1]", "Assertion failed: 1 > 1"],
      ["@near(5 7 1)", "Assertion failed: @near(5 7 1)"],
      ["[[< >] == [< <]]", "Assertion failed: [< >] == [< <]"],
      ["[1 > 0 and 1 > 1]", "Assertion failed: 1 > 0 and 1 > 1"],
      [
        '[1 == 2] --because "they are twins"',
        "Assertion failed: 1 == 2, because they are twins",
      ],
      [
        '@near(5 7 1) --because "they are twins"',
        "Assertion failed: @near(5 7 1), because they are twins",
      ],
      // Written by its place, as before, it is the whole error.
      ['[1 == 2] "not the same"', "not the same"],
      ['[1 == 1] "a" --because "b"', "the reason is given twice"],
      ['1 == 1 "a" --because "b"', "the reason is given twice"],
      ["[5 ~= 7]", "write `assert @near!($a $b 5)`"],
      ["@near(5 7 -1)", "the delta must be nonnegative"],
      ["[1 == 1] --delta 1", "--delta requires the ~= operator"],
      [`[true or ${read("bool")}]`, "would check nothing"],
      ["[1 == 1] == 1", "cannot compare a list"],
    ])
      await expect(run(`assert ${line}`)).rejects.toThrow(error);
  });

  it("compiles a comparison to the calldata it had without brackets", async () => {
    for (const condition of [
      `${read("uint256")} >= 10`,
      `${read("uint256")} > 10`,
      `5 < ${read("uint256")}`,
      `${read("uint256")} != 7`,
      `${read("uint256")} > ${read("uint256")}`,
      `${read("int256")} <= -5`,
      `${read("uint256[]")} == [3 5]`,
      `${read("string")} == "ok"`,
      `${read("bool")} == true`,
    ]) {
      const [data, ...others] = await run(
        `assert [${condition}] --because "it pays the rent"`,
      );
      expect(others).toEqual([]);
      expect(data).toStartWith("0x");
      // `>` names what a command gives, so it compares in brackets only.
      if (!condition.includes(" > "))
        expect(await run(`assert ${condition} "it pays the rent"`)).toEqual([
          data,
        ]);
    }
  });

  it("compiles @near! to what ~= with --delta was", async () => {
    const [n, i] = [read("uint256"), read("int256")];
    for (const [a, b, delta] of [
      [n, "5", "2"],
      ["5", n, "2"],
      [i, "-100", "5"],
      [n, n, "2"],
      [n, "5", n],
      [i, n, n],
    ]) {
      const [data, ...others] = await run(`assert @near!(${a} ${b} ${delta})`);
      expect(others).toEqual([]);
      expect(data).toStartWith("0x");
      expect(await run(`assert ${a} ~= ${b} --delta ${delta}`)).toEqual([data]);
    }
    // Beside something else it is a boolean like any other.
    const [both] = await run(
      `assert [@near!(${n} 5 2) and not @near!(${n} 50 delta:2)]`,
    );
    expect(both).toStartWith("0x");
  });

  it("takes a reason after a boolean alone", async () => {
    const [data] = await run(`assert ${read("bool")} --because "it is on"`);
    for (const same of [
      `assert [${read("bool")}] --because "it is on"`,
      `assert ${read("bool")} "it is on"`,
    ])
      expect(await run(same)).toEqual([data]);
    expect(await run(`assert ${read("bool")}`)).not.toEqual([data]);
  });
});
