import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Safe from "..";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "change-threshold",
  description: "Change the signature threshold of the Safe.",
  args: [
    {
      name: "threshold",
      exactInteger: true,
      type: "number",
      runtime: true,
      description: "New signature threshold",
    },
  ],
  async run(module: Safe, { threshold }, { report }) {
    const safe = await module.resolveSafe();

    return report
      .task(
        phrase("Change the threshold of Safe $safe to $newThreshold", {
          safe,
          newThreshold: threshold,
        }),
      )
      .send(
        "change the threshold",
        encodeAction(safe, "changeThreshold(uint256)", [threshold]),
        { noun: "change" },
      );
  },
});
