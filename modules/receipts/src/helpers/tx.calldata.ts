import { bytes, defineHelper } from "@evmcrispr/sdk";
import type Receipts from "..";
import { resolveTxContext } from "../utils/txContext";

export default defineHelper({
  name: "tx.calldata",
  batchable: false,
  experimental: true,
  description:
    "Full input data of a transaction, including the 4-byte selector. Replay it with `exec <target> <calldata>` or decode it with @abi.decodeCall.",
  returnType: "bytes",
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
    return bytes(ctx.tx.input);
  },
});
