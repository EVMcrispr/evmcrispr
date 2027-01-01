import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import MathModule from "@evmcrispr/module-math";
import type { AssertionAction } from "@evmcrispr/sdk/onchain/compiler";

const account = "0x1111111111111111111111111111111111111111";
const { registry } = createEvml().use(MathModule);
const rate = (name: string) => `@math:ln!(${account}::!{${name}()(uint256)})`;
async function bound(expression: string, value: string) {
  const [action] = await new Interpreter(registry, { account }).interpret(
    `load math\nassert ${expression} == ${value}`,
  );
  return BigInt(
    (action as AssertionAction).compiled.param.constraints[0].referenceData,
  );
}

describe("the units of a conditional result", () => {
  for (const helper of ["orElse", "ifElse"]) {
    const choose = (other: string) =>
      helper === "orElse"
        ? `@orElse!(${rate("primary")} ${other})`
        : `@ifElse!(@bool!(${account}::!{ok()(bool)} == true) ? ${rate("primary")} : ${other})`;
    it(`@${helper}! keeps both branches' decimal places`, async () => {
      const result = choose(rate("backup"));
      expect(await bound(result, "1")).toBe(10n ** 18n);
      expect(await bound(result, "0.5")).toBe(5n * 10n ** 17n);
    });
    it(`@calc! rejects the scaled result of @${helper}!`, async () => {
      const result = choose(rate("backup"));
      await expect(bound(`@calc!(${result} + 1)`, "1")).rejects.toThrow(
        "Checked arithmetic requires unscaled integer operands",
      );
    });
    it(`@${helper}! refuses branches with different scales`, async () => {
      await expect(
        bound(choose(`${account}::!{raw()(int256)}`), "1"),
      ).rejects.toThrow(`@${helper}! branches carry different scales`);
    });
  }
});
