import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import {
  getSmartCompileContext,
  isRuntimeValue,
  type SmartAmount,
  smartOperation,
  smartRead,
} from "@evmcrispr/sdk/onchain";
import type Safe from "..";
import { findListPredecessor, toBigInt } from "../utils";
import { ownersAfterPending, thresholdAfterPending } from "../utils/pending";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "remove-owner",
  description:
    "Remove an owner from the Safe, lowering the threshold if it would exceed the remaining owners.",
  args: [
    { name: "owner", type: "address", description: "Owner address to remove" },
  ],
  opts: [
    {
      name: "threshold",
      exactInteger: true,
      runtime: true,
      type: "number",
      description:
        "New signature threshold (defaults to the current one, capped at the remaining owner count)",
    },
  ],
  async run(
    module: Safe,
    { owner: { value: owner } },
    { opts, interpreters, report },
  ) {
    const safe = await module.resolveSafe();

    const owners = await ownersAfterPending(module, interpreters, safe);
    const prevOwner = findListPredecessor(owners, owner, "owner");

    let threshold: SmartAmount;
    if (opts.threshold !== undefined) {
      threshold = isRuntimeValue(opts.threshold)
        ? opts.threshold
        : toBigInt(opts.threshold);
    } else {
      const current = getSmartCompileContext(module)
        ? smartRead(module, safe, "getThreshold() returns (uint256)", [])
        : await thresholdAfterPending(module, interpreters, safe);
      const remaining = BigInt(owners.length - 1);
      threshold = smartOperation(module, "min", current, remaining);
    }

    return report
      .task(phrase("Remove owner $owner from Safe $safe", { owner, safe }))
      .send(
        "remove the owner",
        encodeAction(safe, "removeOwner(address,address,uint256)", [
          prevOwner,
          owner,
          threshold,
        ]),
        { noun: "change" },
      );
  },
});
