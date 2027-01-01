import {
  checkedRange,
  defineHelper,
  ErrorException,
  Num,
} from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  compileExpr,
  constBigInt,
  isRuntimeValue,
  kindOf,
  liveRead,
  materializeWord,
  OP_SELECTORS,
  opReadParam,
} from "@evmcrispr/sdk/onchain";
import type MathModule from "..";

/** Floor integer square root (Newton, bigint). */
function isqrt(v: bigint): bigint {
  checkedRange(v, false);
  if (v < 2n) return v;
  let x0 = v;
  let x1 = (v + 1n) >> 1n;
  while (x1 < x0) {
    x0 = x1;
    x1 = (x1 + v / x1) >> 1n;
  }
  return x0;
}

export default defineHelper({
  name: "sqrt",
  description: "Integer square root (floor).",
  returnType: "number",
  args: [
    {
      name: "expression",
      type: "number",
      rest: true,
      description: "Unsigned numeric expression to take the square root of",
    },
  ],
  async run(_module: MathModule, { expression }) {
    const values = Array.isArray(expression) ? expression : [];
    if (values.length !== 1) {
      throw new ErrorException("@sqrt expects a single numeric value");
    }
    const v = Num(values[0]);
    if (v.lt(Num.fromBigInt(0n))) {
      throw new ErrorException("@sqrt needs an unsigned operand");
    }
    return Num.fromBigInt(isqrt(v.toBigInt()));
  },
  compile: async (ctx, node): Promise<Scalar> => {
    if (node.args.length === 0) {
      throw new ErrorException("@sqrt! expects a numeric expression");
    }
    const o = await compileExpr(ctx, node.args, "num");
    if (kindOf(o) === "Int" || (!isRuntimeValue(o) && constBigInt(o) < 0n)) {
      throw new ErrorException("@sqrt! needs an unsigned operand");
    }
    if (!isRuntimeValue(o)) {
      return Num.fromBigInt(isqrt(constBigInt(o)));
    }
    return liveRead(
      opReadParam(ctx, OP_SELECTORS.sqrt, [materializeWord(ctx, o)]),
      "uint256",
    );
  },
});
