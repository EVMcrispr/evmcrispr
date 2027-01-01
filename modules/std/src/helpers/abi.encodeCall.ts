import {
  bytes,
  defineHelper,
  ErrorException,
  encodeCalldata,
} from "@evmcrispr/sdk";
import { concatParam } from "@evmcrispr/sdk/onchain";
import { payloadParam } from "@evmcrispr/sdk/onchain/compiler";
import type { AbiFunction } from "viem";
import { parseAbiItem, toFunctionSelector } from "viem";
import type Std from "..";
import {
  buildStandardEncoding,
  constantEncoding,
  encodingDescriptor,
} from "../utils/abiParts";

function parseSignature(signature: string) {
  const bare = signature.startsWith("function ")
    ? signature.slice(9)
    : signature;
  return parseAbiItem(`function ${bare}`) as AbiFunction;
}

export default defineHelper({
  name: "abi.encodeCall",
  description: "ABI-encode a function call from its signature and arguments.",
  compileDescription:
    "The signature must be constant; live arguments may include arrays and tuples.",
  returnType: "bytes",
  args: [
    {
      name: "signature",
      type: "write-abi",
      description: "Function signature (e.g. `transfer(address,uint256)`)",
    },
    {
      name: "params",
      type: "any",
      description: "Arguments to encode",
      rest: true,
    },
  ],
  async run(_: Std, { signature, params }) {
    return bytes(encodeCalldata(parseSignature(signature), params));
  },
  // Canonical argument encoding plus the constant function selector.
  compile: async (ctx, node) => {
    const [sigNode, ...paramNodes] = node.args;
    const signature = await encodingDescriptor(ctx, "abi.encodeCall!", sigNode);
    let fnABI: AbiFunction;
    try {
      fnABI = parseSignature(signature);
    } catch (_err) {
      throw new ErrorException(
        `@abi.encodeCall! invalid signature: \`${signature}\``,
      );
    }
    const fixed = await constantEncoding(
      ctx,
      "abi.encodeCall!",
      fnABI.inputs.length,
      paramNodes,
      (values) => encodeCalldata(fnABI, values),
    );
    if (fixed) return fixed;
    const encoded = await buildStandardEncoding(ctx, fnABI.inputs, paramNodes);
    const selector = toFunctionSelector(fnABI);
    return {
      kind: "call",
      param: concatParam(ctx, [selector, encoded]),
      cat: "Bytes",
      calldata: {
        selector,
        arguments: payloadParam(ctx, encoded, [{ type: "bytes" }], [0]),
      },
    };
  },
});
