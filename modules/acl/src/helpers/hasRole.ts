import { defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { accessControlAbi, accessManagerAbi, resolveRole } from "../utils";

export default defineValueHelper<AccessControl>({
  name: "hasRole",
  batchable: false,
  description:
    "Whether an account holds a role on an AccessControl contract (string roles) or an AccessManager (numeric role ids).",
  returnType: "bool",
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
    { name: "account", type: "address", description: "Account to check" },
  ],
  // The role says which of the two access systems is read.
  fixed: ["role"],
  value: ({ target, role, account }) => {
    const resolved = resolveRole(role);
    return resolved.system === "access-control"
      ? read(target, accessControlAbi, "hasRole", [resolved.role, account])
      : read(target, accessManagerAbi, "hasRole", [resolved.roleId, account], {
          word: "isMember",
        });
  },
});
