import {
  checkedRange,
  defineHelper,
  ErrorException,
  expWad,
  INT256_MAX,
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
  name: "exp",
  description:
    "e raised to a wad-scaled power, in wad (1e18) fixed point. Continuous growth over a period: a rate r compounded continuously multiplies a balance by exp(r).",
  compileDescription:
    "Accepts live values and carries the result’s wad scale for surrounding arithmetic.",
  returnType: "number",
  args: [
    {
      name: "exponent",
      type: "number",
      description: "Wad-scaled exponent, e.g. 0.05e18",
    },
  ],
  async run(_module: MathModule, { exponent }) {
    const integer = Num(exponent).toBigInt();
    checkedRange(integer, true);
    return Num.fromBigInt(expWad(integer)).withSigned(true);
  },
  compile: async (ctx, node): Promise<Scalar> => {
    const o = await compileOperand(ctx, node.args[0]);
    if (kindOf(o) !== "Int" && kindOf(o) !== "Uint")
      throw new ErrorException("@exp! requires a numeric operand");

    if (!isRuntimeValue(o)) {
      checkedRange(constBigInt(o), true);
      return Num.fromScaled(
        expWad(constBigInt(o)),
        10n ** 18n,
        true,
      ).withSigned(true);
    }
    const param = materializeWord(ctx, o);
    const signedParam =
      kindOf(o) === "Uint"
        ? constrainWord(ctx, param, constraint("Lte", INT256_MAX))
        : param;
    return liveRead(
      opReadParam(ctx, OP_SELECTORS.expWad, [signedParam]),
      "int256",
      { scale: 18 },
    );
  },
});
