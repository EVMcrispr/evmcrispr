import { defineHelper, Num } from "@evmcrispr/sdk";
import type Std from "..";

export default defineHelper({
  name: "gas.price",
  batchable: false,
  description: "Current gas price in wei.",
  returnType: "number",
  args: [],
  async run(module: Std) {
    const client = await module.getClient();
    const price = await client.getGasPrice();
    return Num.fromBigInt(price);
  },
});
