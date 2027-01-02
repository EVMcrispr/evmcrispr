import { defineCommand, encodeAction, fieldItem, unwrap } from "@evmcrispr/sdk";
import type Vault from "..";
import { requireOperatorSupport } from "../erc7540";
import { rejectNative } from "../utils/amounts";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-operator",
  description:
    "Approve (default) or revoke an operator on an ERC-7540 vault. Operators can request and claim on behalf of the connected account.",
  args: [
    {
      name: "operator",
      runtime: true,
      type: "address",
      description: "Operator account to approve or revoke",
    },
    { name: "on", type: "keyword" },
    {
      name: "vault",
      type: "address",
      description: "ERC-7540 vault address",
    },
    {
      name: "approved",
      runtime: true,
      type: "bool",
      optional: true,
      description: "Pass `false` to revoke the operator (defaults to `true`)",
    },
  ],
  completions: { approved: () => [fieldItem("false")] },
  async run(
    module: Vault,
    { operator: operatorArg, vault: { value: vault }, approved = true },
    { report },
  ) {
    const operator = unwrap(operatorArg);

    rejectNative(vault);
    await requireOperatorSupport(module, vault);
    return report
      .task(
        approved === false
          ? "Revoke an operator of the vault"
          : "Approve an operator of the vault",
      )
      .send(
        "set the operator",
        encodeAction(vault, "setOperator(address,bool)", [operator, approved]),
        { noun: "change" },
      );
  },
});
