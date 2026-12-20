import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { superfluidPoolAbi } from "../abis";

export default defineReadHelper<Superfluid>({
  name: "units",
  batchable: false,
  description: "Share units a member holds in a GDA pool.",
  returnType: "number",
  args: [
    { name: "pool", type: "address", description: "GDA pool address" },
    { name: "member", type: "address", description: "Pool member" },
  ],
  read: {
    abi: superfluidPoolAbi,
    function: "getUnits",
    on: "pool",
    args: ["member"],
  },
});
