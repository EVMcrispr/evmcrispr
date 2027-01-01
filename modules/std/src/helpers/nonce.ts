import { defineHelper, Num } from "@evmcrispr/sdk";
import type Std from "..";

export default defineHelper({
  name: "nonce",
  batchable: false,
  description:
    "Number of transactions sent from an address (its account nonce), read over plain RPC. For contracts it counts the CREATEs they performed. There is no on-chain form: the EVM has no nonce opcode.",
  returnType: "number",
  args: [{ name: "address", type: "address", description: "Account address" }],
  async run(module: Std, { address: { value: address } }) {
    const client = await module.getClient();
    const count = await client.getTransactionCount({ address });
    return Num(count);
  },
});
