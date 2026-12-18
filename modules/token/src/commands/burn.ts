import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Token from "..";

export default defineCommand<Token>({
  smartSupport: { kind: "runtime" },
  name: "burn",
  description:
    "Burn tokens from the connected account (ERC20Burnable burn function).",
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
  ],
  async run(_module, { amount, token }, { report }) {
    return report
      .task(words`Burn ${words.amount(token, amount)}`)
      .send("burn", encodeAction(token, "burn(uint256)", [amount]), {
        noun: "burn",
      });
  },
});
