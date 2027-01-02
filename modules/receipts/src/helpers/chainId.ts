import { defineHelper, Num } from "@evmcrispr/sdk";
import { encodeOperator, opsCall } from "@evmcrispr/sdk/onchain";
import type Receipts from "..";

export default defineHelper({
  name: "chainId",
  batchable: false,
  description: "The chain id of the chain the script runs against.",
  returnType: "number",
  args: [],
  async run(module: Receipts) {
    const client = await module.getClient();
    return Num(BigInt(await client.getChainId()));
  },
  compile: async (ctx) => {
    return opsCall(ctx, encodeOperator("chainId"), "uint256");
  },
});
