import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { defaultAdminRulesAbi } from "../utils";

export default defineReadHelper<AccessControl>({
  name: "pendingDefaultAdmin",
  batchable: false,
  description:
    "Pending default admin of an AccessControlDefaultAdminRules contract (the zero address when no transfer is in progress).",
  compileDescription:
    "Reads the pending admin of the pair, not the accept schedule.",
  returnType: "address",
  args: [
    {
      name: "contract",
      type: "address",
      description: "AccessControlDefaultAdminRules contract address",
    },
  ],
  read: {
    abi: defaultAdminRulesAbi,
    function: "pendingDefaultAdmin",
    on: "contract",
    // (newAdmin, acceptSchedule)
    word: 0,
  },
});
