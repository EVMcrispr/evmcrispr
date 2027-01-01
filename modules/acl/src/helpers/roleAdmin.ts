import { defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { accessControlAbi, accessManagerAbi, resolveRole } from "../utils";

export default defineValueHelper<AccessControl>({
  name: "roleAdmin",
  batchable: false,
  description:
    "Admin role that controls a role: a bytes32 value on AccessControl contracts, a role id on AccessManagers.",
  returnType: ["bytes32", "number"],
  args: [
    {
      name: "target",
      type: "address",
      description: "AccessControl contract or AccessManager address",
    },
    {
      name: "role",
      type: ["number", "string"],
      description:
        "Role name (e.g. MINTER_ROLE), bytes32 value, or AccessManager role id",
    },
  ],
  // The role says which of the two access systems is read.
  fixed: ["role"],
  value: ({ target, role }) => {
    const resolved = resolveRole(role);
    return resolved.system === "access-control"
      ? read(target, accessControlAbi, "getRoleAdmin", [resolved.role])
      : read(target, accessManagerAbi, "getRoleAdmin", [resolved.roleId]);
  },
});
