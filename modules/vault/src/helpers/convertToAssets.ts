import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc4626Abi } from "../erc4626";

export default defineReadHelper<Vault>({
  name: "convertToAssets",
  batchable: false,
  description:
    "Amount of underlying assets an ERC-4626 vault would return for a given amount of shares, in base units of the asset.",
  returnType: "number",
  args: [
    {
      name: "vault",
      type: "address",
      description: "ERC-4626 vault address",
    },
    {
      name: "shares",
      type: "number",
      description: "Share amount, in base units (wei)",
    },
  ],
  read: {
    abi: erc4626Abi,
    function: "convertToAssets",
    on: "vault",
    expects: "an ERC-4626 vault",
    args: ["shares"],
  },
});
