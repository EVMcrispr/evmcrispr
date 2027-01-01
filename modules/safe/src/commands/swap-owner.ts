import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type Safe from "..";
import { findListPredecessor } from "../utils";
import { ownersAfterPending } from "../utils/pending";

export default defineCommand({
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
  async run(
    module: Safe,
    { oldOwner: { value: oldOwner }, newOwner: newOwnerArg },
    { interpreters, report },
  ) {
    const newOwner = unwrap(newOwnerArg);

    const safe = await module.resolveSafe();

    const owners = await ownersAfterPending(module, interpreters, safe);
    const prevOwner = findListPredecessor(owners, oldOwner, "owner");

    return report
      .task(
        phrase("Replace owner $owner of Safe $safe with $newOwner", {
          owner: oldOwner,
          safe,
          newOwner,
        }),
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
