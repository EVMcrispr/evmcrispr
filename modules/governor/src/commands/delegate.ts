import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Governor from "..";

export default defineCommand<Governor>({
  smartSupport: { kind: "runtime" },
  name: "delegate",
  description:
    "Delegate the voting power the connected account holds in an ERC20Votes/ERC721Votes token.",
  args: [
    {
      name: "token",
      type: "address",
      runtime: true,
      description: "Votes token address",
    },
    { name: "to", type: "keyword" },
    {
      name: "delegatee",
      type: "address",
      runtime: true,
      description: "Account receiving the voting power",
    },
  ],
  async run(_module, { token, delegatee }, { report }) {
    return report
      .task(
        words`Delegate the votes of ${words.token(token)} to ${words.or(delegatee, "an account")}`,
      )
      .send("delegate", encodeAction(token, "delegate(address)", [delegatee]), {
        noun: "delegation",
      });
  },
});
