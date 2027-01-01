import { defineCommand, ErrorException } from "@evmcrispr/sdk";
import type Frames from "..";
import { deployReference } from "../reference-deploy";
import { referenceInput } from "../reference-input";
import { requireOptions } from "./_options";

const command = defineCommand<Frames>({
  smartSupport: {
    kind: "incompatible",
    reason: "The account is created now, by a transaction of its own.",
  },
  name: "new-account",
  description:
    "Create or reuse a host-configured ERC-8286 reference account and bind its address to <variable>.",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the account address to",
    },
  ],
  opts: [
    {
      name: "salt",
      type: "number",
      description: "Deployment salt (default 0)",
    },
    {
      name: "validator",
      type: "address",
      description:
        "Reference secp256k1 or leanSPHINCS validator (requires --init-data)",
    },
    {
      name: "init-data",
      type: "bytes",
      description:
        "ABI-encoded secp256k1 address or raw 36-byte leanSPHINCS public key (requires --validator)",
    },
    {
      name: "route",
      type: "number",
      description:
        "ERC-8286 protocol dispatch (0, default) or contract dispatch (1)",
    },
  ],
  async run(module, { variable }, { opts, report }) {
    if (opts.validator === undefined || opts["init-data"] === undefined)
      throw new ErrorException("ERC-8286 requires --validator and --init-data");
    const ref = referenceInput(
      await module.getChainId(),
      opts.validator,
      opts["init-data"],
      opts.salt,
      opts.route,
    );
    await deployReference(module, report, ref);
    module.setVariable(variable, ref.account);
  },
});

export default requireOptions(command, ["validator", "init-data"]);
