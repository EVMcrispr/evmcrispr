import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { superfluidPoolAbi } from "../abis";

export default defineReadHelper<Superfluid>({
  name: "memberFlowrate",
  batchable: false,
  description:
    "The slice of the distribution flow of a GDA pool currently streaming to a member, in wei per second.",
  returnType: "number",
  args: [
    { name: "pool", type: "address", description: "GDA pool address" },
    { name: "member", type: "address", description: "Pool member" },
  ],
  read: {
    abi: superfluidPoolAbi,
    function: "getMemberFlowRate",
    on: "pool",
    args: ["member"],
  },
});
