import { defineHelper, Num } from "@evmcrispr/sdk";
import type Receipts from "..";
import { resolveTxContext } from "../utils/txContext";

export default defineHelper({
  name: "tx.value",
  batchable: false,
  experimental: true,
  description: "Native value sent with a transaction, in wei.",
  returnType: "number",
  args: [
    { name: "hash", type: "bytes32", description: "Transaction hash" },
    {
      name: "chain",
      type: "chain",
      optional: true,
      description: "Chain to look on (default: current chain)",
    },
  ],
  async run(module: Receipts, { hash: { value: hash }, chain: chainArg }) {
    const chain = chainArg?.toString();

    const ctx = await resolveTxContext(module, hash, chain);
    return Num.fromBigInt(ctx.tx.value);
  },
});
