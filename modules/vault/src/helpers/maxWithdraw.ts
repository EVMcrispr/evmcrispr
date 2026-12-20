import { connectedAccount, defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc4626Abi } from "../erc4626";

export default defineReadHelper<Vault>({
  name: "maxWithdraw",
  batchable: false,
  description:
    "Maximum amount of underlying assets an account can withdraw from an ERC-4626 vault, in base units of the asset.",
  returnType: "number",
  args: [
    {
      name: "vault",
      type: "address",
      description: "ERC-4626 vault address",
    },
    {
      name: "account",
      type: "address",
      optional: true,
      description: "Account to inspect (defaults to the connected account)",
    },
  ],
  read: {
    abi: erc4626Abi,
    function: "maxWithdraw",
    on: "vault",
    expects: "an ERC-4626 vault",
    args: ["account"],
    defaults: { account: connectedAccount },
  },
});
