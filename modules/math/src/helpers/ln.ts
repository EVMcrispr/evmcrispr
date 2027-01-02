import {
  checkedRange,
  defineHelper,
  ErrorException,
  INT256_MAX,
  lnWad,
  Num,
} from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  compileOperand,
  constBigInt,
  constraint,
  constrainWord,
  isRuntimeValue,
  kindOf,
  liveRead,
  materializeWord,
  OP_SELECTORS,
  opReadParam,
} from "@evmcrispr/sdk/onchain";
import type MathModule from "..";

export default defineHelper({
  name: "ln",
  description:
    "The natural logarithm of a wad-scaled value, in wad (1e18) fixed point. The inverse of exp: it turns a growth factor back into the rate that produced it.",
  compileDescription:
    "Accepts live values and carries the result’s wad scale for surrounding arithmetic.",
  returnType: "number",
  args: [
    {
      name: "value",
      type: "number",
      description: "Wad-scaled value, strictly above zero",
    },
  ],
  async run(_module: MathModule, { value }) {
    const integer = Num(value).toBigInt();
    checkedRange(integer, true);
    return Num.fromBigInt(lnWad(integer)).withSigned(true);
  },
  compile: async (ctx, node): Promise<Scalar> => {
    const o = await compileOperand(ctx, node.args[0]);
    if (kindOf(o) !== "Int" && kindOf(o) !== "Uint")
      throw new ErrorException("@ln! requires a numeric operand");
    if (!isRuntimeValue(o) && constBigInt(o) <= 0n) {
      throw new ErrorException("@ln! is undefined at or below zero");
    }

    if (!isRuntimeValue(o)) {
      checkedRange(constBigInt(o), true);
      return Num.fromScaled(lnWad(constBigInt(o)), 10n ** 18n, true).withSigned(
        true,
      );
    }
    const param = materializeWord(ctx, o);
    const signedParam =
      kindOf(o) === "Uint"
        ? constrainWord(ctx, param, constraint("Lte", INT256_MAX))
        : param;
    return liveRead(
      opReadParam(ctx, OP_SELECTORS.lnWad, [signedParam]),
      "int256",
      { scale: 18 },
    );
  },
});
