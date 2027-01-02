import { ErrorException } from "@evmcrispr/sdk";
import {
  type CompileCtx,
  coreCall,
  firstWordOf,
  type InputParam,
  isRuntimeValue,
  kindOf,
  type Live,
  materializeWord,
  type Scalar,
} from "@evmcrispr/sdk/onchain";
import {
  branchAbi,
  branchCompatible,
  formatParamType,
  scaleOf,
  signedAlike,
} from "@evmcrispr/sdk/onchain/compiler";
import type { Hex } from "viem";

// A helper describes a collection by its elements and transport. A captured
// array or tuple instead carries the full ABI type. Both use the Bytes category.
function payloadType({ collection, abiType }: Live): string {
  if (!collection) return formatParamType(abiType);
  const { transport, element, lanes } = collection;
  return `${transport}(${(lanes ?? [element]).map(formatParamType).join(",")})`;
}

/** The core passes through whichever branch wins. The surrounding expression
 * must be able to interpret the result without knowing which one it was. */
export function branchResult(
  ctx: CompileCtx,
  helper: "@ifElse!" | "@orElse!",
  a: Scalar,
  b: Scalar,
  encode: (first: InputParam, second: InputParam) => Hex,
): Scalar {
  const [first, second] = signedAlike(a, b);
  if (
    (kindOf(first) === "Int" && kindOf(second) === "Uint") ||
    (kindOf(first) === "Uint" && kindOf(second) === "Int")
  )
    throw new ErrorException(
      `${helper} cannot mix signed and unsigned numeric branches; explicitly convert both branches to the same integer type`,
    );
  if (!branchCompatible(kindOf(first), kindOf(second)))
    throw new ErrorException(
      `${helper} branches must resolve to the same kind of value, got ${kindOf(first)} and ${kindOf(second)} — the judge compares whichever one ${helper === "@ifElse!" ? "wins" : "resolved"}`,
    );
  const scale = scaleOf(first);
  if (scale !== scaleOf(second))
    throw new ErrorException(
      `${helper} branches carry different scales — align them (e.g. read both at the same precision) before branching`,
    );

  // The outcome is cut to one word for scalar branches.
  const word = (operand: Scalar) => firstWordOf(materializeWord(ctx, operand));
  const result = coreCall(
    ctx,
    encode(word(first), word(second)),
    branchAbi(first, second),
  );
  if (
    kindOf(first) === "Bytes" &&
    isRuntimeValue(first) &&
    isRuntimeValue(second)
  ) {
    if (payloadType(first) !== payloadType(second))
      throw new ErrorException(
        `${helper} branches must have the same collection type`,
      );
    if (first.collection) result.collection = first.collection;
  }
  if (scale) result.scale = scale;
  return result;
}
