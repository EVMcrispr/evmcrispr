import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Token from "..";

export default defineCommand<Token>({
  smartSupport: { kind: "runtime" },
  name: "set-approval-for-all",
  description:
    "Approve or revoke an operator for all ERC721 or ERC1155 tokens of the connected account.",
  args: [
    {
      name: "token",
      type: "address",
      runtime: true,
      description: "Token address",
    },
    {
      name: "operator",
      type: "address",
      runtime: true,
      description: "Operator address",
    },
    {
      name: "approved",
      type: "bool",
      runtime: true,
      description: "true to approve, false to revoke",
    },
  ],
  async run(_module, { token, operator, approved }, { report }) {
    return report
      .task(
        words`${approved === false ? "Revoke" : "Approve"} ${words.or(operator, "an operator")} for all of ${words.token(token)}`,
      )
      .send(
        "set the operator",
        encodeAction(token, "setApprovalForAll(address,bool)", [
          operator,
          approved,
        ]),
        { noun: "change" },
      );
  },
});
