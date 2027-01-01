import {
  defineCommand,
  ErrorException,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import type AccessControl from "..";
import { resolveSmartRole } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "grant",
  description:
    "Grant a role on an AccessControl contract (string roles, hashed with keccak256) or an AccessManager (numeric role ids).",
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
    { name: "to", type: "keyword" },
    {
      name: "account",
      type: "address",
      runtime: true,
      description: "Account to grant to",
    },
  ],
  opts: [
    {
      name: "delay",
      explicitZero: true,
      runtime: true,
      type: "number",
      description:
        "Execution delay for the grantee, in time units (e.g. 1d; AccessManager role ids only)",
    },
  ],
  async run(
    _module: AccessControl,
    { role, target: targetArg, account: accountArg },
    { opts, report },
  ) {
    const target = unwrap(targetArg);
    const account = unwrap(accountArg);

    const resolved = resolveSmartRole(role);

    if (resolved.system === "access-control") {
      if (opts.delay !== undefined) {
        throw new ErrorException(
          "--delay only applies to AccessManager numeric role ids; AccessControl roles have no execution delay",
        );
      }
      return report
        .task(phrase("Grant a role to $account", { account }))
        .send(
          "grant the role",
          encodeAction(target, "grantRole(bytes32,address)", [
            resolved.role,
            account,
          ]),
          { noun: "grant" },
        );
    }

    return report
      .task(phrase("Grant a role to $account", { account }))
      .send(
        "grant the role",
        encodeAction(target, "grantRole(uint64,address,uint32)", [
          resolved.roleId,
          account,
          opts.delay ?? Num.fromBigInt(0n),
        ]),
        { noun: "grant" },
      );
  },
});
