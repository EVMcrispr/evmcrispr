import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "transfer-ownership",
  description:
    "Transfer ownership of an Ownable contract. On Ownable2Step contracts this stages the pending owner, who must then accept.",
  args: [
    { name: "of", type: "keyword" },
    {
      name: "contract",
      type: "address",
      runtime: true,
      description: "Ownable contract address",
    },
    { name: "to", type: "keyword" },
    {
      name: "newOwner",
      type: "address",
      runtime: true,
      description: "New owner address",
    },
  ],
  async run(_module, { contract, newOwner }, { report }) {
    return named(
      report,
      encodeAction(contract, "transferOwnership(address)", [newOwner]),
      "Transfer the ownership to",
      newOwner,
      { does: "transfer it", noun: "transfer" },
    );
  },
});
