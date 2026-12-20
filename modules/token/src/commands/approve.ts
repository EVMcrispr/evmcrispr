import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  words,
} from "@evmcrispr/sdk";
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
    { name: "for", type: "command", description: "Keyword `for`" },
    {
      name: "spender",
      type: "address",
      runtime: true,
      description: "Spender address",
    },
  ],
  completions: { for: () => [fieldItem("for")] },
  async run(_module, { amount, token, for: forKeyword, spender }, { report }) {
    if (forKeyword !== "for") {
      throw new ErrorException(`expected keyword "for", got "${forKeyword}"`);
    }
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
