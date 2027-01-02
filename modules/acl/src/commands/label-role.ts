import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { smartManagerRoleId } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "label-role",
  description:
    "Attach a human-readable label to an AccessManager role (emitted as an event for off-chain indexing).",
  args: [
    {
      name: "manager",
      type: "address",
      runtime: true,
      description: "AccessManager address",
    },
    {
      name: "roleId",
      runtime: true,
      type: ["number", "string"],
      description: "Role id (or ADMIN_ROLE / PUBLIC_ROLE)",
    },
    {
      name: "label",
      runtime: true,
      type: "string",
      description: "Human-readable role name",
    },
  ],
  async run(
    _module: AccessControl,
    { manager: managerArg, roleId, label: labelArg },
    { report },
  ) {
    const manager = unwrap(managerArg);
    const label = unwrap(labelArg);

    return report
      .task(phrase("Label a role of $contract", { contract: manager }))
      .send(
        "label the role",
        encodeAction(manager, "labelRole(uint64,string)", [
          smartManagerRoleId(roleId),
          label,
        ]),
        { noun: "change" },
      );
  },
});
