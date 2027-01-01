import {
  checkedRange,
  defineHelper,
  ErrorException,
  INT256_MAX,
  lnWad,
  Num,
} from "@evmcrispr/sdk";
import type { Operand } from "@evmcrispr/sdk/onchain";
import {
  compileOperand,
  constBigInt,
  constraint,
  constrainWord,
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
  compile: async (ctx, node): Promise<Operand> => {
    const o = await compileOperand(ctx, node.args[0]);
    if (o.cat !== "Int" && o.cat !== "Uint")
      throw new ErrorException("@ln! requires a numeric operand");
    if (o.kind === "const" && constBigInt(o) <= 0n) {
      throw new ErrorException("@ln! is undefined at or below zero");
    }

    if (o.kind === "const") {
      checkedRange(constBigInt(o), true);
      return {
        kind: "const",
        cat: "Int",
        value: Num.fromScaled(lnWad(constBigInt(o)), 10n ** 18n, true),
      };
    }
    const param = materializeWord(ctx, o);
    const signedParam =
      o.cat === "Uint"
        ? constrainWord(ctx, param, constraint("Lte", INT256_MAX))
        : param;
    return {
      kind: "call",
      param: opReadParam(ctx, OP_SELECTORS.lnWad, [signedParam]),
      cat: "Int",
      scale: 18,
    };
  },
});
