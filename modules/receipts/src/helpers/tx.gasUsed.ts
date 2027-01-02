import { defineHelper, Num } from "@evmcrispr/sdk";
import type Receipts from "..";
import { requireReceipt, resolveTxContext } from "../utils/txContext";

export default defineHelper({
  name: "tx.gasUsed",
  batchable: false,
  experimental: true,
  description: "Gas used by a transaction (units of gas, not wei).",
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
    return Num.fromBigInt(requireReceipt(ctx).gasUsed);
  },
});
