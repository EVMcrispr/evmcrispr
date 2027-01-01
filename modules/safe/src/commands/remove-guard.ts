import { defineCommand, phrase } from "@evmcrispr/sdk";
import { zeroAddress } from "viem";
import type Safe from "..";
import { encodeGuardChange } from "../utils";

export default defineCommand<Safe>({
  smartSupport: {
    kind: "static",
    reason:
      "This command has no value arguments; it emits the fixed guard removal call chosen by --module.",
  },
  name: "remove-guard",
  description:
    "Remove the transaction guard of the Safe, or with --module its module guard (Safe v1.5.0 or later).",
  args: [],
  opts: [
    {
      name: "module",
      type: "bool",
      description:
        "Remove the module guard instead of the transaction guard (Safe v1.5.0 or later, or upgraded by safe:upgrade earlier in the block)",
    },
  ],
  async run(module, _args, { opts, report }) {
    const change = await encodeGuardChange(
      module,
      "safe:remove-guard",
      zeroAddress,
      !!opts.module,
      report,
    );
    const kind = opts.module ? "module" : "transaction";
    const safe = await module.resolveSafe();
    return report
      .task(phrase("Remove the $kind guard of Safe $safe", { kind, safe }))
      .send("remove the guard", change, { noun: "change" });
  },
});
