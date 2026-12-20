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
    { name: "from", type: "command", description: "Keyword `from`" },
    {
      name: "owner",
      type: "address",
      runtime: true,
      description: "Account to debit",
    },
    { name: "to", type: "command", description: "Keyword `to`" },
    {
      name: "recipient",
      type: "address",
      runtime: true,
      description: "Recipient",
    },
  ],
  completions: {
    from: () => [fieldItem("from")],
    to: () => [fieldItem("to")],
  },
  async run(
    _module,
    { amount, token, from, owner, to, recipient },
    { report },
  ) {
    if (from !== "from") {
      throw new ErrorException(`expected keyword "from", got "${from}"`);
    }
    if (to !== "to") {
      throw new ErrorException(`expected keyword "to", got "${to}"`);
    }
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
