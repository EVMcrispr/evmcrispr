import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  words,
} from "@evmcrispr/sdk";
import type Safe from "..";
import { findListPredecessor } from "../utils";
import { ownersAfterPending } from "../utils/pending";

export default defineCommand<Safe>({
  smartSupport: { kind: "runtime" },
  name: "swap-owner",
  description: "Replace an owner of the Safe with a new address.",
  args: [
    { name: "oldOwner", type: "address", description: "Owner to replace" },
    { name: "for", type: "command", description: "Keyword `for`" },
    {
      name: "newOwner",
      runtime: true,
      type: "address",
      description: "New owner address",
    },
  ],
  completions: { for: () => [fieldItem("for")] },
  async run(
    module,
    { oldOwner, for: forKeyword, newOwner },
    { interpreters, report },
  ) {
    if (forKeyword !== "for") {
      throw new ErrorException(`expected keyword "for", got "${forKeyword}"`);
    }
    const safe = await module.resolveSafe();

    const owners = await ownersAfterPending(module, interpreters, safe);
    const prevOwner = findListPredecessor(owners, oldOwner, "owner");

    return report
      .task(
        words`Replace owner ${oldOwner} of Safe ${safe} with ${words.or(newOwner, "another")}`,
      )
      .send(
        "replace the owner",
        encodeAction(safe, "swapOwner(address,address,address)", [
          prevOwner,
          oldOwner,
          newOwner,
        ]),
        { noun: "change" },
      );
  },
});
