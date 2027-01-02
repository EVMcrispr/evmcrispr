import { defineCommand, ErrorException } from "@evmcrispr/sdk";
import type Sim from "..";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason: "Simulation expectations inspect executed receipts at build time.",
  },
  name: "expect",
  description: "Assert that a condition is true.",
  args: [
    {
      name: "condition",
      type: "bool",
      description: "Boolean condition to assert",
    },
  ],
  async run(_module: Sim, { condition }, { report }) {
    if (condition) report.note("Assertion passed");
    else throw new ErrorException("An assertion failed.");
  },
});
