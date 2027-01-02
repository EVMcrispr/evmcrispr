import { defineHelper } from "@evmcrispr/sdk";
import { encodeOperator, opsCall } from "@evmcrispr/sdk/onchain";
import type Receipts from "..";

export default defineHelper<Receipts>({
  name: "tx.gasPrice",
  description: "Gas price of the executing transaction, in wei.",
  returnType: "number",
  args: [],
  compile: async (ctx) => {
    return opsCall(ctx, encodeOperator("gasPrice"), "uint256");
  },
});
