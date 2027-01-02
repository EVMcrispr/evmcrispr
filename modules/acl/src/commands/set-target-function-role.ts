import {
  defineCommand,
  ErrorException,
  encodeAction,
  normalizeSignature,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { toFunctionSelector } from "viem";
import type AccessControl from "..";
import { smartManagerRoleId } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-target-function-role",
  description:
    "Map functions of a managed contract to the AccessManager role required to call them.",
  args: [
    {
      name: "manager",
      type: "address",
      runtime: true,
      description: "AccessManager address",
    },
    {
      name: "target",
      type: "address",
      runtime: true,
      description: "Managed contract address",
    },
    {
      name: "roleId",
      runtime: true,
      type: ["number", "string"],
      description:
        "Role id required to call the functions (or ADMIN_ROLE / PUBLIC_ROLE)",
    },
    {
      name: "signatures",
      type: "array",
      description: "Function signatures to gate",
    },
  ],
  async run(
    _module: AccessControl,
    { manager: managerArg, target: targetArg, roleId, signatures },
    { report },
  ) {
    const manager = unwrap(managerArg);
    const target = unwrap(targetArg);

    const selectors = signatures.map((value) => {
      const sig = unwrap(value);
      if (typeof sig !== "string") {
        throw new ErrorException(
          `<signatures> must contain function signatures, got ${sig}`,
        );
      }
      try {
        return toFunctionSelector(normalizeSignature(sig));
      } catch {
        throw new ErrorException(`invalid function signature: ${sig}`);
      }
    });

    return report
      .task(phrase("Set the role that calls $contract", { contract: target }))
      .send(
        "set the role",
        encodeAction(
          manager,
          "setTargetFunctionRole(address,bytes4[],uint64)",
          [target, selectors, smartManagerRoleId(roleId)],
        ),
        { noun: "change" },
      );
  },
});
