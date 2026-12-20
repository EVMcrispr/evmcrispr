import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { cfaForwarderAbi } from "../abis";
import { cfaForwarder } from "../addresses";
import { superTokenAddress } from "../utils/onchain";
import { requireCore } from "../utils/protocol";
import { parseFlowRate } from "../utils/rate";

export default defineReadHelper<Superfluid>({
  name: "buffer",
  batchable: false,
  description:
    "Buffer deposit locked when opening a stream at the given flow rate (typically a few hours of streaming; Ethereum mainnet enforces per-token minimums).",
  returnType: "number",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol or address",
    },
    {
      name: "flowrate",
      type: "number",
      description: "Flow rate in wei per second, e.g. 1000e18/mo",
    },
  ],
  read: {
    abi: cfaForwarderAbi,
    function: "getBufferAmountByFlowrate",
    on: async (module) => cfaForwarder(await requireCore(module)),
    args: ["token", "flowrate"],
    resolve: {
      token: superTokenAddress,
      flowrate: (rate) => parseFlowRate(rate, "<flowrate>"),
    },
  },
});
