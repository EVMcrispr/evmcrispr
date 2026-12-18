import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
} from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "transfer-ownership",
  description:
    "Transfer ownership of an Ownable contract. On Ownable2Step contracts this stages the pending owner, who must then accept.",
  args: [
    { name: "of", type: "command", description: "Keyword `of`" },
    {
      name: "contract",
      type: "address",
      runtime: true,
      description: "Ownable contract address",
    },
    { name: "to", type: "command", description: "Keyword `to`" },
    {
      name: "newOwner",
      type: "address",
      runtime: true,
      description: "New owner address",
    },
  ],
  completions: {
    of: () => [fieldItem("of")],
    to: () => [fieldItem("to")],
  },
  async run(_module, { of, contract, to, newOwner }, { report }) {
    if (of !== "of") {
      throw new ErrorException(`expected keyword "of", got "${of}"`);
    }
    if (to !== "to") {
      throw new ErrorException(`expected keyword "to", got "${to}"`);
    }
    return named(
      report,
      encodeAction(contract, "transferOwnership(address)", [newOwner]),
      "Transfer the ownership to",
      newOwner,
      { does: "transfer it", noun: "transfer" },
    );
  },
});
