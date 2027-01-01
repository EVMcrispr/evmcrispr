import {
  bytes,
  defineHelper,
  ErrorException,
  NodeType,
  Num,
  roundExactInteger,
} from "@evmcrispr/sdk";
import {
  compileOperand,
  fixedArg,
  isBangHelperNode,
  materializeWord,
  rawParam,
  wordOpParam,
} from "@evmcrispr/sdk/onchain";
import type { Hex } from "viem";
import { keccak256, toHex } from "viem";
import type Contracts from "..";

const elementIndex = (index: unknown): bigint => {
  const i = Num(index);
  if (!i.isInteger() || i.num < 0n)
    throw new ErrorException("index must be a non-negative integer");
  return roundExactInteger(i, "trunc").num;
};

export default defineHelper({
  name: "slot.array",
  description:
    "Derive the storage slot of element index of a dynamic array declared at a base slot: keccak256(base) + index.",
  compileDescription:
    "The base slot must be a constant; the index may be live, e.g. a length read. Reading the slot on-chain needs a target with an extsload-style getter.",
  returnType: "bytes32",
  args: [
    {
      name: "base",
      type: "bytes32",
      description: "Declared slot of the array",
    },
    { name: "index", type: "number", description: "Element index" },
  ],
  async run(_: Contracts, { base: { value: base }, index }) {
    const i = elementIndex(index);
    const start = BigInt(keccak256(base as Hex));
    return bytes(toHex(BigInt.asUintN(256, start + i), { size: 32 }));
  },
  // keccak256(base) folds at composition (the base is constant), so a
  // live index costs exactly one add. The plain face wraps mod 2^256
  // where the on-chain add is checked — unreachable for any real index.
  compile: async (ctx, node) => {
    const [baseNode, indexNode] = node.args;
    if (
      !baseNode ||
      baseNode.type === NodeType.CallExpression ||
      isBangHelperNode(baseNode)
    ) {
      throw new ErrorException(
        "@slot.array! base slot must be a constant — it names a position in a declared storage layout",
      );
    }
    const base = await fixedArg(ctx, baseNode, "base slot", "bytes32");
    const start = keccak256(base);
    if (
      !indexNode ||
      (indexNode.type !== NodeType.CallExpression &&
        !isBangHelperNode(indexNode))
    ) {
      const i = elementIndex(await ctx.interpreters.interpretNode(indexNode));
      return {
        kind: "const",
        cat: "Bytes32",
        value: toHex(BigInt.asUintN(256, BigInt(start) + i), {
          size: 32,
        }),
      };
    }
    const o = await compileOperand(ctx, indexNode);
    if (o.kind !== "call") {
      throw new ErrorException(
        "@slot.array! could not compile the index — pass it as a plain constant",
      );
    }
    if (o.cat !== "Uint")
      throw new ErrorException(
        "@slot.array! index must be an unsigned integer",
      );
    return {
      kind: "call",
      param: wordOpParam(
        ctx,
        "add",
        false,
        rawParam(start),
        materializeWord(ctx, o),
      ),
      cat: "Bytes32",
    };
  },
});
