import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";
import { resolveSmartRole } from "../utils";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "revoke",
  description:
    "Revoke a role on an AccessControl contract (string roles, hashed with keccak256) or an AccessManager (numeric role ids).",
  args: [
    {
      name: "role",
      runtime: true,
      type: ["number", "string"],
      description:
        "Role name (e.g. MINTER_ROLE), bytes32 value, or AccessManager role id; runtime roles must be bytes32 or integers",
    },
    { name: "on", type: "keyword" },
    {
      name: "target",
      type: "address",
      runtime: true,
      description: "AccessControl contract or AccessManager address",
    },
    { name: "from", type: "keyword" },
    {
      name: "account",
      type: "address",
      runtime: true,
      description: "Account to revoke from",
    },
  ],
  async run(_module, { role, target, account }, { report }) {
    const resolved = resolveSmartRole(role);

    if (resolved.system === "access-control") {
      return named(
        report,
        encodeAction(target, "revokeRole(bytes32,address)", [
          resolved.role,
          account,
        ]),
        "Revoke a role from",
        account,
        { does: "revoke the role", noun: "revocation" },
      );
    }

    return named(
      report,
      encodeAction(target, "revokeRole(uint64,address)", [
        resolved.roleId,
        account,
      ]),
      "Revoke a role from",
      account,
      { does: "revoke the role", noun: "revocation" },
    );
  },
});
