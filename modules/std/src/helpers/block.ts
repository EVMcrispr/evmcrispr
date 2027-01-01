import { defineHelper, ErrorException, Num } from "@evmcrispr/sdk";
import type Std from "..";

export default defineHelper({
  name: "block",
  batchable: false,
  description: "[number, timestamp] of the latest or a specific block.",
  returnType: "array",
  args: [
    {
      name: "blockNumber",
      type: "number",
      description: "Block number (omit for latest)",
      optional: true,
    },
  ],
  async run(module: Std, { blockNumber }) {
    const requested = blockNumber === undefined ? undefined : Num(blockNumber);
    if (requested && (!requested.isInteger() || requested.num < 0n))
      throw new ErrorException("block number must be a non-negative integer");
    const client = await module.getClient();
    const block = await client.getBlock(
      requested ? { blockNumber: requested.toBigInt() } : undefined,
    );
    if (requested && block.number !== requested.toBigInt())
      throw new ErrorException(
        `asked for block ${requested}, but the node returned block ${block.number}`,
      );
    if (typeof block.number !== "bigint" || typeof block.timestamp !== "bigint")
      throw new ErrorException("the node returned an incomplete block");
    return [Num.fromBigInt(block.number), Num.fromBigInt(block.timestamp)];
  },
});
