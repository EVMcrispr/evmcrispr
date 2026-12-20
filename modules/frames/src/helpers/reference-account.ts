import { defineHelper } from "@evmcrispr/sdk";
import type Frames from "..";
import { referenceInput } from "../reference-input";

export default defineHelper<Frames>({
  name: "reference-account",
  batchable: false,
  description:
    "Predict a direct ERC-8286 account for the reference secp256k1 or leanSPHINCS validator without reading the chain.",
  returnType: "address",
  args: [
    {
      name: "validator",
      type: "address",
      description:
        "Address of the reference secp256k1 or leanSPHINCS validator",
    },
    {
      name: "initData",
      type: "bytes",
      description:
        "ABI-encoded secp256k1 address or raw 36-byte leanSPHINCS public key",
    },
    {
      name: "salt",
      type: "number",
      optional: true,
      description: "Deployment salt (default 0)",
    },
    {
      name: "route",
      type: "number",
      optional: true,
      description: "Protocol dispatch (0, default) or contract dispatch (1)",
    },
  ],
  async run(module, { validator, initData, salt, route }) {
    return referenceInput(
      await module.getChainId(),
      validator,
      initData,
      salt,
      route,
    ).account;
  },
});
