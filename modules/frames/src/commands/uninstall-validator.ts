import { defineCommand } from "@evmcrispr/sdk";
import type Frames from "..";
import { validatorCall } from "../validator-change";

export default defineCommand<Frames>({
  name: "uninstall-validator",
  description:
    "Remove a pinned reference validator in a standalone ERC-8286 account transaction authorized by another validator.",
  smartSupport: {
    kind: "incompatible",
    reason: "A validator change needs its own frames:tx.",
  },
  args: [
    {
      name: "validator",
      type: "address",
      description: "Installed reference validator to remove",
    },
  ],
  opts: [
    {
      name: "gas",
      type: "number",
      description:
        "Execution gas for the uninstall call, overriding the frames:tx limit for this call",
    },
  ],
  async run(module, { validator }, { node, opts }) {
    return validatorCall(
      module,
      node,
      { kind: "uninstall", validator },
      opts.gas,
    );
  },
});
