import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc4626Abi } from "../erc4626";

export default defineReadHelper<Vault>({
  name: "totalAssets",
  batchable: false,
  description:
    "Total amount of underlying assets managed by an ERC-4626 vault, in base units of the asset.",
  returnType: "number",
  args: [
    {
      name: "vault",
      type: "address",
      description: "ERC-4626 vault address",
    },
  ],
  read: {
    abi: erc4626Abi,
    function: "totalAssets",
    on: "vault",
    expects: "an ERC-4626 vault",
  },
});
