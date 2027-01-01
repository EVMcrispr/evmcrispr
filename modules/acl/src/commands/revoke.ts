import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { resolveSmartRole } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "revoke",
  description:
    "Revoke a role on an AccessControl contract (string roles, hashed with keccak256) or an AccessManager (numeric role ids).",
  args: [
    {
      name: "role",
      runtime: true,
      type: ["number", "string", "bytes32"],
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
  async run(
    _module: AccessControl,
    { role, target: targetArg, account: accountArg },
    { report },
  ) {
    const target = unwrap(targetArg);
    const account = unwrap(accountArg);

    const resolved = resolveSmartRole(role);

    if (resolved.system === "access-control") {
      return report
        .task(phrase("Revoke a role from $account", { account }))
        .send(
          "revoke the role",
          encodeAction(target, "revokeRole(bytes32,address)", [
            resolved.role,
            account,
          ]),
          { noun: "revocation" },
        );
    }

    return report
      .task(phrase("Revoke a role from $account", { account }))
      .send(
        "revoke the role",
        encodeAction(target, "revokeRole(uint64,address)", [
          resolved.roleId,
          account,
        ]),
        { noun: "revocation" },
      );
  },
});
