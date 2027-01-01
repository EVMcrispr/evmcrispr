import type { Node } from "@evmcrispr/sdk";
import { asNum, ErrorException, isNum, Num } from "@evmcrispr/sdk";
import {
  type CompileCtx,
  compileOperand,
  type Operand,
} from "@evmcrispr/sdk/onchain";

/**
 * Select an extreme from the interpreted operands of min or max,
 * the off-chain mirror of the compile faces' `variadicOperands`.
 *
 * That includes the one-array-of-them shape: `@max([1 2 3])` is what the
 * argument description has always promised and what `@max!` accepts, and it
 * is also the shape a live `uint256[]` read arrives in, so rejecting it made
 * the array form on-chain-only for no reason a caller could see.
 */
export function extreme(values: unknown, helper: "min" | "max"): Num {
  let list = Array.isArray(values) ? values : [];
  // A single array argument IS the operand list. Unwrapped before the arity
  // check, so `@max([1 2 3])` counts three operands rather than one.
  if (list.length === 1 && Array.isArray(list[0])) {
    list = list[0];
  }
  if (list.length < 2) {
    throw new ErrorException(`@${helper} needs at least two operands`);
  }
  const number = (value: unknown) => {
    const n = asNum(value);
    if (!n) throw new ErrorException(`@${helper} operands must be numeric`);
    return n;
  };
  let result = number(list[0]);
  let signed = result.signed;
  for (let i = 1; i < list.length; i++) {
    const n = number(list[i]);
    signed ||= n.signed;
    if (helper === "min" ? n.lt(result) : n.gt(result)) result = n;
  }
  return result.withSigned(signed);
}

/** The plain number declaration also accepts decimal text. An on-chain
 * read must already have the unsigned integer type. */
export async function unsignedOperand(
  ctx: CompileCtx,
  node: Node,
  reason: string,
): Promise<Operand> {
  const operand = await compileOperand(ctx, node);
  if (operand.cat === "Uint") return operand;
  if (
    operand.kind === "const" &&
    operand.cat === "String" &&
    isNum(operand.value)
  ) {
    const value = Num(operand.value);
    if (!value.signed) return { kind: "const", cat: "Uint", value };
  }
  throw new ErrorException(reason);
}
