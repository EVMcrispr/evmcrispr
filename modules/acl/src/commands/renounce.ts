import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { resolveSmartRole } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "renounce",
  description:
    "Renounce a role held by the connected account on an AccessControl contract or an AccessManager.",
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
  ],
  async run(module: AccessControl, { role, target: targetArg }, { report }) {
    const target = unwrap(targetArg);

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
