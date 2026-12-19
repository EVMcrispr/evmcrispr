import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Token from "..";

export default defineCommand<Token>({
  smartSupport: { kind: "runtime" },
  name: "mint",
  description:
    "Mint tokens to an account. Calls the mint(address,uint256) function commonly exposed by OpenZeppelin-based ERC20 tokens (usually role- or owner-gated).",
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
    { name: "to", type: "keyword" },
    {
      name: "account",
      type: "address",
      runtime: true,
      description: "Recipient",
    },
  ],
  async run(_module, { amount, token, account }, { report }) {
    return report
      .task(
        words`Mint ${words.amount(token, amount)} to ${words.or(account, "an account")}`,
      )
      .send(
        "mint",
        encodeAction(token, "mint(address,uint256)", [account, amount]),
        { noun: "mint" },
      );
  },
});
