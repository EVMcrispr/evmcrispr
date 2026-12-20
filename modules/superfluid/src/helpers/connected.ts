import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { gdaForwarderAbi } from "../abis";
import { GDA_FORWARDER } from "../addresses";

export default defineReadHelper<Superfluid>({
  name: "connected",
  batchable: false,
  description:
    "Whether a member is connected to a GDA pool (connected members see pool earnings in their balance automatically).",
  returnType: "bool",
  args: [
    { name: "pool", type: "address", description: "GDA pool address" },
    { name: "member", type: "address", description: "Pool member" },
  ],
  read: {
    abi: gdaForwarderAbi,
    function: "isMemberConnected",
    on: () => GDA_FORWARDER,
    args: ["pool", "member"],
  },
});
