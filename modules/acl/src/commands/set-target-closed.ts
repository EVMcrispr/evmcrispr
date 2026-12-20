import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "set-target-closed",
  description:
    "Close or reopen a contract managed by an AccessManager. While closed, all calls to its restricted functions revert.",
  args: [
    {
      name: "manager",
      type: "address",
      runtime: true,
      description: "AccessManager address",
    },
    {
      name: "target",
      type: "address",
      runtime: true,
      description: "Managed contract address",
    },
    {
      name: "closed",
      type: "bool",
      runtime: true,
      description: "true to close, false to reopen",
    },
  ],
  async run(_module, { manager, target, closed }, { report }) {
    return named(
      report,
      encodeAction(manager, "setTargetClosed(address,bool)", [target, closed]),
      "Open or close",
      target,
      { does: "change it", noun: "change" },
    );
  },
});
