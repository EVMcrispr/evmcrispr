import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type AragonOSx from "..";
import { resolveTarget } from "../utils/commands";
import { permissionId } from "../utils/permissions";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "revoke",
  description:
    "Revoke a permission on the DAO or one of its plugins from an entity.",
  args: [
    {
      name: "permission",
      type: "permission",
      description: "Permission name (e.g. EXECUTE) or bytes32 id",
    },
    { name: "on", type: "keyword" },
    {
      name: "where",
      type: "plugin",
      description: "Target: `dao`, a plugin identifier, or an address",
    },
    { name: "from", type: "keyword" },
    {
      name: "who",
      runtime: true,
      type: "address",
      description: "Address losing the permission (or ANY_ENTITY)",
    },
  ],
  async run(
    module: AragonOSx,
    { permission: permissionArg, where: whereArg, who: whoArg },
    { report },
  ) {
    const permission = String(permissionArg);
    const where = String(whereArg);
    const who = unwrap(whoArg);

    const dao = module.requireCurrentDAO("revoke");
    const target = resolveTarget(module, where, "revoke");

    return report
      .task(
        phrase("Revoke $permission on $target from $account", {
          permission,
          target,
          account: who,
        }),
      )
      .send(
        "revoke the permission",
        encodeAction(dao.address, "revoke(address,address,bytes32)", [
          target,
          who,
          permissionId(permission),
        ]),
        { noun: "revocation" },
      );
  },
});
