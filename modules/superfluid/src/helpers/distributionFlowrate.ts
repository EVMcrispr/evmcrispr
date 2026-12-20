import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { gdaForwarderAbi } from "../abis";
import { GDA_FORWARDER } from "../addresses";
import { superTokenAddress } from "../utils/onchain";

export default defineReadHelper<Superfluid>({
  name: "distributionFlowrate",
  batchable: false,
  description:
    "Flow rate a distributor is currently streaming into a GDA pool, in wei per second.",
  returnType: "number",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol or address",
    },
    { name: "from", type: "address", description: "Distributor account" },
    { name: "pool", type: "address", description: "GDA pool address" },
  ],
  read: {
    abi: gdaForwarderAbi,
    function: "getFlowDistributionFlowRate",
    on: () => GDA_FORWARDER,
    args: ["token", "from", "pool"],
    resolve: { token: superTokenAddress },
  },
});
