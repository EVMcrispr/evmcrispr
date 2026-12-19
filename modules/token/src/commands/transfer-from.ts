import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Token from "..";

export default defineCommand<Token>({
  smartSupport: { kind: "runtime" },
  name: "transfer-from",
  description:
    "Transfer ERC20 tokens from one account to another, consuming the sender allowance.",
  args: [
    {
      name: "amount",
      type: "number",
      runtime: true,
      description: "Amount in token units (wei)",
    },
    {
      name: "token",
      type: "address",
      runtime: true,
      description: "Token address",
    },
    { name: "from", type: "keyword" },
    {
      name: "owner",
      type: "address",
      runtime: true,
      description: "Account to debit",
    },
    { name: "to", type: "keyword" },
    {
      name: "recipient",
      type: "address",
      runtime: true,
      description: "Recipient",
    },
  ],
  async run(_module, { amount, token, owner, recipient }, { report }) {
    return report
      .task(
        words`Transfer ${words.amount(token, amount)} from ${words.or(owner, "an account")} to ${words.or(recipient, "an account")}`,
      )
      .send(
        "transfer",
        encodeAction(
          token,
          "transferFrom(address,address,uint256) returns (bool)",
          [owner, recipient, amount],
        ),
        { noun: "transfer" },
      );
  },
});
