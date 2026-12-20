import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "accept-default-admin-transfer",
  description:
    "Accept a pending default admin transfer after its schedule has passed. Must be sent by the pending admin.",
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
      encodeAction(contract, "acceptDefaultAdminTransfer()", []),
      "Accept the admin role of",
      contract,
      { does: "accept the role", noun: "acceptance" },
    );
  },
});
