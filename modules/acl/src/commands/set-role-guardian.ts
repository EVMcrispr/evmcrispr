import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { smartManagerRoleId } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-role-guardian",
  description:
    "Set the guardian role allowed to cancel scheduled operations of an AccessManager role.",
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
      name: "guardianRoleId",
      runtime: true,
      type: ["number", "string"],
      description: "New guardian role id",
    },
  ],
  async run(
    _module: AccessControl,
    { manager: managerArg, roleId, guardianRoleId },
    { report },
  ) {
    const manager = unwrap(managerArg);

    return report
      .task(
        phrase("Set the guardian of a role of $contract", {
          contract: manager,
        }),
      )
      .send(
        "set the guardian role",
        encodeAction(manager, "setRoleGuardian(uint64,uint64)", [
          smartManagerRoleId(roleId),
          smartManagerRoleId(guardianRoleId),
        ]),
        { noun: "change" },
      );
  },
});
