import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { cfaForwarderAbi } from "../abis";
import { cfaForwarder } from "../addresses";
import { superTokenAddress } from "../utils/onchain";
import { requireCore } from "../utils/protocol";

export default defineReadHelper<Superfluid>({
  name: "flow",
  batchable: false,
  description:
    "Current flow rate between a sender and a receiver, in wei per second (0 when no stream exists).",
  returnType: "number",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol or address",
    },
    { name: "sender", type: "address", description: "Stream sender" },
    { name: "receiver", type: "address", description: "Stream receiver" },
  ],
  read: {
    abi: cfaForwarderAbi,
    function: "getFlowrate",
    on: async (module) => cfaForwarder(await requireCore(module)),
    args: ["token", "sender", "receiver"],
    resolve: { token: superTokenAddress },
  },
});
