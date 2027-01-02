import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import MathModule from "@evmcrispr/module-math";
import { isSmartBatchAction } from "@evmcrispr/sdk";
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

describe("folded fixed-point values", () => {
  const live = `@math:exp!(${account}::!{x()(int256)})`;
  const one = "@math:exp!(0)";
  it("keeps a folded signed value signed after smart assignment", async () => {
    for (const assigned of [false, true]) {
      await expect(
        new Interpreter(registry, { account }).interpret(
          `load math
batch !(
  ${assigned ? `set $x! ${one}` : ""}
  exec ${account} "f(uint256)" @math:pow!(${assigned ? "$x!" : one} 2)
)`,
        ),
      ).rejects.toThrow("@pow! needs unsigned operands");
    }
  });

  it("encodes a folded bound once, including a fallback and a mirrored comparison", async () => {
    expect(await bound(live, one)).toBe(10n ** 18n);
    expect(await bound(one, live)).toBe(10n ** 18n);
    expect(await bound(`@orElse!(${live} ${one})`, one)).toBe(10n ** 18n);
    expect(await bound(live, "@math:pow!(15e17 2)")).toBe(225n * 10n ** 16n);
  });

  it("encodes a folded tolerance in the live unit once", async () => {
    const [action] = await new Interpreter(registry, { account }).interpret(
      `load math\nassert ${live} ~= 1 --delta ${one}`,
    );
    expect(
      BigInt(
        (action as AssertionAction).compiled.param.constraints[0].referenceData,
      ),
    ).toBe(10n ** 18n);
  });

  it("records the same fixed-point word in the smart plan and calldata", async () => {
    const [action] = await new Interpreter(registry, { account }).interpret(
      `load math
batch !(
  set $x! ${one}
  exec ${account} "f(int256)" $x!
)`,
    );
    if (!isSmartBatchAction(action)) throw new Error("expected a smart batch");
    const [step] = action.plan.steps;
    if (step.kind !== "composable") throw new Error("expected a typed call");
    expect(BigInt(step.execution.inputParams[2].paramData)).toBe(10n ** 18n);
    expect(step.call?.args).toEqual([10n ** 18n]);
  });

  it("keeps the unit through a smart batch assignment", async () => {
    await expect(
      new Interpreter(registry, { account }).interpret(
        `load math
batch !(
  set $x! ${one}
  exec ${account} "f(int256)" @calc!($x! + 1)
)`,
      ),
    ).rejects.toThrow("Checked arithmetic requires unscaled integer operands");
  });
});
