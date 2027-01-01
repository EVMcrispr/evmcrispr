import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { resolveSmartRole } from "../utils";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "renounce",
  description:
    "Renounce a role held by the connected account on an AccessControl contract or an AccessManager.",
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
  ],
  async run(module, { role, target }, { report }) {
    const resolved = resolveSmartRole(role);
    // v5 renounceRole takes the caller's own address as confirmation
    const account = await module.getSender();

    if (resolved.system === "access-control") {
      return report
        .task(phrase("Renounce a role on $contract", { contract: target }))
        .send(
          "renounce the role",
          encodeAction(target, "renounceRole(bytes32,address)", [
            resolved.role,
            account,
          ]),
          { noun: "renunciation" },
        );
    }

    return report
      .task(phrase("Renounce a role on $contract", { contract: target }))
      .send(
        "renounce the role",
        encodeAction(target, "renounceRole(uint64,address)", [
          resolved.roleId,
          account,
        ]),
        { noun: "renunciation" },
      );
  },
});
