import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Token from "..";

export default defineCommand<Token>({
  smartSupport: { kind: "runtime" },
  name: "approve",
  description: "Approve a spender for an ERC20 token allowance.",
  args: [
    {
      name: "amount",
      type: "number",
      runtime: true,
      description: "Allowance in token units (wei)",
    },
    {
      name: "token",
      type: "address",
      runtime: true,
      description: "Token address",
    },
    { name: "for", type: "keyword" },
    {
      name: "spender",
      type: "address",
      runtime: true,
      description: "Spender address",
    },
  ],
  async run(_module, { amount, token, spender }, { report }) {
    return report
      .task(
        words`Approve ${words.amount(token, amount)} for ${words.or(spender, "an account")}`,
      )
      .send(
        "approve",
        encodeAction(token, "approve(address,uint256) returns (bool)", [
          spender,
          amount,
        ]),
        { noun: "approval" },
      );
  },
});
