import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Safe from "..";

export default defineCommand<Safe>({
  smartSupport: { kind: "runtime" },
  name: "enable-module",
  description:
    "Enable a module on the Safe, allowing it to execute transactions without owner signatures (e.g. a Zodiac module).",
  args: [
    {
      name: "module",
      type: "address",
      runtime: true,
      description: "Module address to enable",
    },
  ],
  async run(module, { module: moduleAddress }, { report }) {
    const safe = await module.resolveSafe();

    return report
      .task(
        phrase("Enable module $module on Safe $safe", {
          module: moduleAddress,
          safe,
        }),
      )
      .send(
        "enable the module",
        encodeAction(safe, "enableModule(address)", [moduleAddress]),
        { noun: "change" },
      );
  },
});
