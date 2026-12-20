import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { defaultAdminRulesAbi } from "../utils";

export default defineReadHelper<AccessControl>({
  name: "defaultAdminDelay",
  batchable: false,
  description:
    "Delay in seconds applied to default admin transfers of an AccessControlDefaultAdminRules contract.",
  returnType: "number",
  args: [
    {
      name: "contract",
      type: "address",
      description: "AccessControlDefaultAdminRules contract address",
    },
  ],
  read: {
    abi: defaultAdminRulesAbi,
    function: "defaultAdminDelay",
    on: "contract",
  },
});
