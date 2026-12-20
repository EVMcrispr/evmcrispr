import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { defaultAdminRulesAbi } from "../utils";

export default defineReadHelper<AccessControl>({
  name: "defaultAdmin",
  batchable: false,
  description:
    "Current default admin of an AccessControlDefaultAdminRules contract.",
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
    function: "defaultAdmin",
    on: "contract",
  },
});
