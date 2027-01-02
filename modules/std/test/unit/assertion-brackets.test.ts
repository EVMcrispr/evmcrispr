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
      "[5 ~= 6] --delta 1",
      "[6 ~= 5] --delta 1",
    ])
      expect(await run(`assert ${held}`)).toEqual([]);
  });

  it("stops with the condition, or with the message", async () => {
    for (const [line, error] of [
      ["[1 > 1]", "Assertion failed: 1 > 1"],
      ["[5 ~= 7] --delta 1", "Assertion failed: 5 ~= 7 --delta 1"],
      ["[[< >] == [< <]]", "Assertion failed: [< >] == [< <]"],
      ["[1 > 0 and 1 > 1]", "Assertion failed: 1 > 0 and 1 > 1"],
      ['[1 == 2] "not the same"', "not the same"],
      ["[5 ~= 7]", "requires a --delta"],
      ["[5 ~= 7] --delta -1", "--delta must be nonnegative"],
      ["[1 == 1] --delta 1", "--delta requires the ~= operator"],
      [`[true or ${read("bool")}]`, "would check nothing"],
      ["[1 == 1] == 1", "cannot compare a list"],
    ])
      await expect(run(`assert ${line}`)).rejects.toThrow(error);
  });

  it("compiles a comparison to the calldata it had without brackets", async () => {
    for (const [condition, options] of [
      [`${read("uint256")} >= 10`],
      [`${read("uint256")} > 10`],
      [`5 < ${read("uint256")}`],
      [`${read("uint256")} != 7`],
      [`${read("uint256")} > ${read("uint256")}`],
      [`${read("int256")} <= -5`],
      [`${read("uint256[]")} == [3 5]`],
      [`${read("string")} == "ok"`],
      [`${read("bool")} == true`],
      [`${read("uint256")} ~= 5`, "--delta 2"],
    ]) {
      const after = `"low" ${options ?? ""}`;
      const [data, ...others] = await run(`assert [${condition}] ${after}`);
      expect(others).toEqual([]);
      expect(data).toStartWith("0x");
      expect(await run(`assert ${condition} ${after}`)).toEqual([data]);
    }
  });

  it("takes a message after a boolean alone", async () => {
    const [data] = await run(`assert ${read("bool")} "off"`);
    expect(await run(`assert [${read("bool")}] "off"`)).toEqual([data]);
    expect(await run(`assert ${read("bool")}`)).not.toEqual([data]);
  });
});
