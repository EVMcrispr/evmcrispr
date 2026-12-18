import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "cancel-default-admin-transfer",
  description:
    "Cancel a pending default admin transfer. Must be sent by the current default admin.",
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
      encodeAction(contract, "cancelDefaultAdminTransfer()", []),
      "Cancel the admin transfer of",
      contract,
      { does: "cancel the transfer", noun: "cancellation" },
    );
  },
});
