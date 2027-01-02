import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import type Receipts from "..";
import { requireReceipt, resolveTxContext } from "../utils/txContext";

export default defineHelper({
  name: "tx.status",
  batchable: false,
  experimental: true,
  description:
    "Whether a transaction succeeded: true on success, false when it reverted. Errors while the transaction is still pending.",
  returnType: "bool",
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
    const { status } = requireReceipt(ctx);
    if (status !== "success" && status !== "reverted")
      throw new ErrorException(
        `The receipt for ${ctx.hash} has no execution status`,
      );
    return status === "success";
  },
});
