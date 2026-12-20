import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "rollback-default-admin-delay",
  description: "Cancel a scheduled default admin delay change.",
  args: [
    {
      name: "contract",
      type: "address",
      runtime: true,
      description: "AccessControlDefaultAdminRules contract address",
    },
  ],
  async run(_module, { contract }, { report }) {
    return named(
      report,
      encodeAction(contract, "rollbackDefaultAdminDelay()", []),
      "Cancel the admin delay change of",
      contract,
      { does: "cancel the change", noun: "cancellation" },
    );
  },
});
