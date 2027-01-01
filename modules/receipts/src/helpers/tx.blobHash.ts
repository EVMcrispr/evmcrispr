import { defineHelper, ErrorException } from "@evmcrispr/sdk";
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

export default defineHelper<Receipts>({
  name: "tx.blobHash",
  description:
    "Versioned hash of a blob carried by the executing transaction, or 0 when the index is out of range.",
  returnType: "bytes32",
  args: [
    {
      name: "index",
      type: "number",
      rest: true,
      description: "Blob index: a constant or an infix expression",
    },
  ],
  compile: async (ctx, node): Promise<Scalar> => {
    if (node.args.length === 0) {
      throw new ErrorException("@tx.blobHash! expects a blob index");
    }
    const n = await compileExpr(ctx, node.args, "num");
    if (kindOf(n) === "Int") {
      throw new ErrorException("@tx.blobHash! index must be unsigned");
    }
    if (!isRuntimeValue(n)) {
      return opsCall(
        ctx,
        encodeOperator("blobHash", [constBigInt(n)]),
        "bytes32",
      );
    }
    return liveRead(
      opReadParam(ctx, OP_SELECTORS.blobHash, [materializeWord(ctx, n)]),
      "bytes32",
    );
  },
});
