import {
  bytes,
  defineHelper,
  ErrorException,
  encodeParams,
  HelperFunctionError,
} from "@evmcrispr/sdk";
import { liveRead } from "@evmcrispr/sdk/onchain";
import type { AbiParameter } from "viem";
import { parseAbiParameters } from "viem";
import type Std from "..";
import {
  buildStandardEncoding,
  constantEncoding,
  encodingDescriptor,
} from "../utils/abiParts";

export default defineHelper({
  name: "abi.encode",
  description:
    "ABI-encode values given a comma-separated type list, like Solidity abi.encode.",
  compileDescription:
    "Encode live ABI values, including tuples and arrays, using a constant type descriptor.",
  returnType: "bytes",
  args: [
    {
      name: "types",
      type: "string",
      description: "Comma-separated Solidity types (e.g. `uint256,address`)",
    },
    {
      name: "values",
      type: "any",
      description: "Values to encode, one per type",
      rest: true,
    },
  ],
  async run(_: Std, { types: { value: types }, values }, { node }) {
    let params: readonly AbiParameter[];
    try {
      params = parseAbiParameters(types) as readonly AbiParameter[];
    } catch (_err) {
      throw new HelperFunctionError(node, `invalid type list: "${types}"`);
    }

    try {
      return bytes(encodeParams(params, values, "abi.encode values"));
    } catch (err) {
      throw new HelperFunctionError(node, (err as Error).message);
    }
  },
  compile: async (ctx, node) => {
    const [typesNode, ...valueNodes] = node.args;
    const types = await encodingDescriptor(ctx, "abi.encode!", typesNode);
    let params: readonly AbiParameter[];
    try {
      params = parseAbiParameters(types) as readonly AbiParameter[];
    } catch (_err) {
      throw new ErrorException(`@abi.encode! invalid type list: \`${types}\``);
    }
    const fixed = await constantEncoding(
      ctx,
      "abi.encode!",
      params.length,
      valueNodes,
      (values) => encodeParams(params, values, "abi.encode values"),
    );
    if (fixed) return fixed;
    return liveRead(
      await buildStandardEncoding(ctx, params, valueNodes),
      "bytes",
    );
  },
});
