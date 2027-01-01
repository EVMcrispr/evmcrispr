import { bytes, defineHelper, ErrorException } from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  compileExpr,
  constBigInt,
  encodeOperator,
  isRuntimeValue,
  kindOf,
  liveRead,
  materializeWord,
  OP_SELECTORS,
  opReadParam,
  opsCall,
} from "@evmcrispr/sdk/onchain";
import type Receipts from "..";
import { resolveBlock } from "../utils/blockContext";

export default defineHelper({
  name: "block.hash",
  countsOwnArgs: true,
  batchable: false,
  description:
    "Hash of a sealed block, addressed by number or tag (default: latest).",
  compileDescription:
    "BLOCKHASH semantics: the block number is required, only the previous 256 blocks are reachable, and anything outside them reads 0.",
  facesDiffer:
    "off-chain it is the hash of any block, and on-chain 0 for those before the last 256",
  returnType: "bytes32",
  args: [
    {
      name: "block",
      type: ["number", "string"],
      optional: true,
      description: "Block number or tag (default: latest)",
    },
    {
      name: "chain",
      type: "chain",
      optional: true,
      description: "Chain to look on (default: current chain)",
    },
  ],
  async run(module: Receipts, { block, chain: chainArg }) {
    const chain = chainArg?.toString();

    const sealed = await resolveBlock(module, block, chain);
    if (sealed.hash === null) {
      throw new ErrorException(
        `block ${block} is still pending and has no hash yet`,
      );
    }
    return bytes(sealed.hash);
  },
  compile: async (ctx, node): Promise<Scalar> => {
    if (node.args.length === 0) {
      throw new ErrorException("@block.hash! expects a block number");
    }
    const n = await compileExpr(ctx, node.args, "num");
    if (kindOf(n) === "Int") {
      throw new ErrorException("@block.hash! block number must be unsigned");
    }
    if (!isRuntimeValue(n)) {
      return opsCall(
        ctx,
        encodeOperator("blockHash", [constBigInt(n)]),
        "bytes32",
      );
    }
    return liveRead(
      opReadParam(ctx, OP_SELECTORS.blockHash, [materializeWord(ctx, n)]),
      "bytes32",
    );
  },
});
