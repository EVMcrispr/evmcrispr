import {
  type Abi,
  decodeAbiParameters,
  encodeFunctionData,
  type Hex,
  toFunctionSelector,
  toFunctionSignature,
} from "viem";

/** Explicit ABI decoding: no RPC, explorers, signature registries or ENS.
 * A review that presents the arguments as the whole call requires an
 * exact encoding. EVML also allows decoding a prefix of a longer call. */
export function decodeLocalCall(abi: Abi, data: Hex, { exact = false } = {}) {
  const selector = data.slice(0, 10).toLowerCase();
  const candidates = abi.filter(
    (item) => item.type === "function" && toFunctionSelector(item) === selector,
  );
  if (candidates.length !== 1)
    throw new Error(
      candidates.length
        ? "ambiguous calldata selector"
        : "unknown calldata selector",
    );
  const fn = candidates[0];
  if (fn.type !== "function") throw new Error("expected function ABI");
  // The selector is already matched. viem compares its spelling case-sensitively.
  const args = fn.inputs.length
    ? decodeAbiParameters(fn.inputs, `0x${data.slice(10)}`)
    : [];
  if (
    exact &&
    encodeFunctionData({ abi: [fn], args }).toLowerCase() !== data.toLowerCase()
  )
    throw new Error("decoded arguments do not account for the full calldata");
  return { signature: toFunctionSignature(fn), args, inputs: fn.inputs };
}
