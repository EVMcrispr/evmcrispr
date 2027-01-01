import { defineCommand } from "@evmcrispr/sdk";
import type Frames from "..";
import { validatorCall } from "../validator-change";

export default defineCommand<Frames>({
  name: "install-validator",
  description:
    "Install a pinned reference validator in a standalone ERC-8286 account transaction.",
  smartSupport: {
    kind: "incompatible",
    reason: "A validator change needs its own frames:tx.",
  },
  args: [
    {
      name: "validator",
      type: "address",
      description: "Uninstalled pinned reference validator",
    },
    {
      name: "initData",
      type: "bytes",
      description:
        "ABI-encoded secp256k1 signer address or raw 36-byte leanSPHINCS public key",
    },
  ],
  opts: [
    {
      name: "gas",
      type: "number",
      description:
        "Execution gas for the install call, overriding the frames:tx limit for this call",
    },
  ],
  async run(module, { validator, initData }, { node, opts }) {
    return validatorCall(
      module,
      node,
      { kind: "install", validator, initData },
      opts.gas,
    );
  },
});
