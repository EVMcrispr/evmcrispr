import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import { timelockAbi } from "../utils";

export default defineReadHelper({
  name: "timelockMinDelay",
  batchable: false,
  description:
    "Minimum delay in seconds a TimelockController enforces on new operations.",
  returnType: "number",
  args: [
    {
      name: "timelock",
      type: "address",
      description: "TimelockController address",
    },
  ],
  read: {
    abi: timelockAbi,
    function: "getMinDelay",
    on: "timelock",
  },
});
