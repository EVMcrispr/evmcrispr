import { bytes, defineHelper, HelperFunctionError } from "@evmcrispr/sdk";
import { concatParam } from "@evmcrispr/sdk/onchain";
import type Std from "..";
import {
  buildAbiParts,
  constantEncoding,
  encodingDescriptor,
  packedEncoding,
} from "../utils/abiParts";

function packedTypes(types: string) {
  return types.split(",").map((type) => type.trim());
}

export default defineHelper({
  name: "abi.encodePacked",
  description:
    "ABI non-standard packed encoding, matching Solidity's abi.encodePacked.",
  compileDescription:
    "Live values are cut to their packed width and live string/bytes values pass through whole, any number per call; the type list, arrays and tuples stay constant.",
  returnType: "bytes",
  args: [
    {
      name: "types",
      type: "string",
      description: 'Comma-separated Solidity types (e.g. "address,uint256")',
    },
    {
      name: "values",
      type: "any",
      description: "Values to encode, one per type",
      rest: true,
    },
  ],
  async run(_: Std, { types: { value: types }, values }, { node }) {
    const typeList = packedTypes(types);

    if (typeList.length !== values.length) {
      throw new HelperFunctionError(
        node,
        `expected ${typeList.length} value(s) for types "${types}", got ${values.length}`,
      );
    }

    try {
      return bytes(packedEncoding(typeList, values));
    } catch (err) {
      throw new HelperFunctionError(
        node,
        `encodePacked failed: ${(err as Error).message}`,
      );
    }
  },
  // Packed encoding is pure composition over concat: every live part is
  // one slice cutting its word to width (a live word is sliced even at
  // full width, which synthesizes the bytes envelope concat expects), a
  // live string/bytes payload rides whole, and constants merge into
  // single hex runs — one concat call total, the way @str.join! composes.
  compile: async (ctx, node) => {
    const [typesNode, ...valueNodes] = node.args;
    const types = packedTypes(
      await encodingDescriptor(ctx, "abi.encodePacked!", typesNode),
    );
    const fixed = await constantEncoding(
      ctx,
      "abi.encodePacked!",
      types.length,
      valueNodes,
      (values) => packedEncoding(types, values),
    );
    if (fixed) return fixed;
    const parts = await buildAbiParts(
      ctx,
      types,
      valueNodes,
      "packed",
      "abi.encodePacked!",
    );
    return { kind: "call", param: concatParam(ctx, parts), cat: "Bytes" };
  },
});
