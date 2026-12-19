import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Safe from "..";
import { findListPredecessor } from "../utils";
import { ownersAfterPending } from "../utils/pending";

export default defineCommand<Safe>({
  smartSupport: { kind: "runtime" },
  name: "swap-owner",
  description: "Replace an owner of the Safe with a new address.",
  args: [
    { name: "oldOwner", type: "address", description: "Owner to replace" },
    { name: "for", type: "keyword" },
    {
      name: "newOwner",
      runtime: true,
      type: "address",
      description: "New owner address",
    },
  ],
  async run(module, { oldOwner, newOwner }, { interpreters, report }) {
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
