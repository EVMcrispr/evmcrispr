import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Safe from "..";

export default defineCommand<Safe>({
  smartSupport: { kind: "runtime" },
  name: "set-fallback-handler",
  description: "Set the fallback handler contract of the Safe.",
  args: [
    {
      name: "handler",
      type: "address",
      runtime: true,
      description: "Fallback handler contract address",
    },
  ],
  async run(module, { handler }, { report }) {
    const safe = await module.resolveSafe();

    return report
      .task(
        phrase("Set the fallback handler of Safe $safe to $contract", {
          safe,
          contract: handler,
        }),
      )
      .send(
        "set the fallback handler",
        encodeAction(safe, "setFallbackHandler(address)", [handler]),
        { noun: "change" },
      );
  },
});
