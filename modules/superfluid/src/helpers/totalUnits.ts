import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import { superfluidPoolAbi } from "../abis";

export default defineReadHelper({
  name: "totalUnits",
  batchable: false,
  description: "Total units across all members of a GDA pool.",
  returnType: "number",
  args: [{ name: "pool", type: "address", description: "GDA pool address" }],
  read: {
    abi: superfluidPoolAbi,
    function: "getTotalUnits",
    on: "pool",
  },
});
