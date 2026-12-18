import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import {
  amountParam,
  getSmartCompileContext,
  isRuntimeValue,
  smartRead,
} from "@evmcrispr/sdk/onchain";
import type Safe from "..";
import { toBigInt } from "../utils";
import { thresholdAfterPending } from "../utils/pending";

export default defineCommand<Safe>({
  smartSupport: { kind: "runtime" },
  name: "add-owner",
  description:
    "Add an owner to the Safe, optionally updating the threshold (keeps the current one by default).",
  args: [
    {
      name: "owner",
      type: "address",
      runtime: true,
      description: "New owner address",
    },
  ],
  opts: [
    {
      name: "threshold",
      runtime: true,
      type: "number",
      description: "New signature threshold (defaults to the current one)",
    },
  ],
  async run(module, { owner }, { opts, interpreters, report }) {
    const safe = await module.resolveSafe();

    const threshold =
      opts.threshold !== undefined
        ? isRuntimeValue(opts.threshold)
          ? opts.threshold
          : toBigInt(opts.threshold)
        : getSmartCompileContext(module)
          ? smartRead(module, safe, "getThreshold() returns (uint256)", [])
          : await thresholdAfterPending(module, interpreters, safe);

    return report
      .task(words`Add owner ${owner} to Safe ${safe}`)
      .send(
        "add the owner",
        encodeAction(safe, "addOwnerWithThreshold(address,uint256)", [
          owner,
          amountParam(threshold),
        ]),
        { noun: "change" },
      );
  },
});
