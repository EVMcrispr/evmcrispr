import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc4626Abi } from "../erc4626";

export default defineReadHelper<Vault>({
  name: "convertToShares",
  batchable: false,
  description:
    "Amount of shares an ERC-4626 vault would mint for a given amount of underlying assets, in base units of the share token.",
  returnType: "number",
  args: [
    {
      name: "vault",
      type: "address",
      description: "ERC-4626 vault address",
    },
    {
      name: "assets",
      type: "number",
      description: "Asset amount, in base units (wei)",
    },
  ],
  read: {
    abi: erc4626Abi,
    function: "convertToShares",
    on: "vault",
    expects: "an ERC-4626 vault",
    args: ["assets"],
  },
});
