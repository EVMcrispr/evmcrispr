import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc4626Abi } from "../erc4626";

export default defineReadHelper<Vault>({
  name: "asset",
  batchable: false,
  description: "Underlying asset token address of an ERC-4626 vault.",
  returnType: "address",
  args: [
    {
      name: "vault",
      type: "address",
      description: "ERC-4626 vault address",
    },
  ],
  read: {
    abi: erc4626Abi,
    function: "asset",
    on: "vault",
    expects: "an ERC-4626 vault",
  },
});
