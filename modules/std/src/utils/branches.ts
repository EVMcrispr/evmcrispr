import { ErrorException } from "@evmcrispr/sdk";
import {
  type CompileCtx,
  coreCall,
  firstWordOf,
  type InputParam,
  materializeWord,
  type Operand,
} from "@evmcrispr/sdk/onchain";
import {
  branchCompatible,
  formatParamType,
  scaleOf,
  signedAlike,
} from "@evmcrispr/sdk/onchain/compiler";
import type { Hex } from "viem";

// A helper describes a collection by its elements and transport. A captured
// array or tuple instead carries the full ABI type. Both use the Bytes category.
function payloadType({
  collection,
  abiType,
}: Extract<Operand, { kind: "call" }>): string {
  if (!collection) return abiType ? formatParamType(abiType) : "bytes";
  const { transport, element, lanes } = collection;
  return `${transport}(${(lanes ?? [element]).map(formatParamType).join(",")})`;
}

/** The core passes through whichever branch wins. The surrounding expression
 * must be able to interpret the result without knowing which one it was. */
export function branchResult(
  ctx: CompileCtx,
  helper: "@ifElse!" | "@orElse!",
  a: Operand,
  b: Operand,
  encode: (first: InputParam, second: InputParam) => Hex,
): Operand {
  const [first, second] = signedAlike(a, b);
  if (
    (first.cat === "Int" && second.cat === "Uint") ||
    (first.cat === "Uint" && second.cat === "Int")
  )
    throw new ErrorException(
      `${helper} cannot mix signed and unsigned numeric branches; explicitly convert both branches to the same integer type`,
    );
  if (!branchCompatible(first.cat, second.cat))
    throw new ErrorException(
      `${helper} branches must resolve to the same kind of value, got ${first.cat} and ${second.cat} — the judge compares whichever one ${helper === "@ifElse!" ? "wins" : "resolved"}`,
    );
  const scale = scaleOf(first);
  if (scale !== scaleOf(second))
    throw new ErrorException(
      `${helper} branches carry different scales — align them (e.g. read both at the same precision) before branching`,
    );

  // The outcome is cut to one word for scalar branches.
  const word = (operand: Operand) => firstWordOf(materializeWord(ctx, operand));
  const result = coreCall(ctx, encode(word(first), word(second)), first.cat);
  if (
    first.cat === "Bytes" &&
    first.kind === "call" &&
    second.kind === "call"
  ) {
    if (payloadType(first) !== payloadType(second))
      throw new ErrorException(
        `${helper} branches must have the same collection type`,
      );
    if (first.collection) result.collection = first.collection;
    if (first.abiType) result.abiType = first.abiType;
  }
  if (first.cat === "Bytes32") {
    const width = (o: Operand) =>
      (o.kind === "call" && o.abiType?.type) || "bytes32";
    if (width(first) !== width(second))
      throw new ErrorException(
        `${helper} branches must have the same byte width`,
      );
    result.abiType = { type: width(first) };
  }
  if (scale) result.scale = scale;
  return result;
}
