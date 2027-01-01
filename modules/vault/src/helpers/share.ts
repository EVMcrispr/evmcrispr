import { defineValueHelper, orElse, read } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc7540Abi } from "../erc7540";

export default defineValueHelper<Vault>({
  name: "share",
  batchable: false,
  description:
    "Share token address of a vault. ERC-7575 vaults expose a separate share token; plain ERC-4626 vaults are their own share token, so the vault address itself is returned.",
  returnType: "address",
  args: [
    {
      name: "vault",
      type: "address",
      description: "Vault address (ERC-7575 or plain ERC-4626)",
    },
  ],
  // A plain ERC-4626 vault has no share() and is its own share token.
  value: ({ vault }) => orElse(read(vault, erc7540Abi, "share"), vault),
});
