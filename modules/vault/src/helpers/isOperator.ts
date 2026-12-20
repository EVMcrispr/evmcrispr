import { connectedAccount, defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc7540Abi } from "../erc7540";

export default defineReadHelper<Vault>({
  name: "isOperator",
  batchable: false,
  description:
    "Whether an account is an approved operator of a controller on an ERC-7540 vault.",
  returnType: "bool",
  args: [
    {
      name: "vault",
      type: "address",
      description: "ERC-7540 vault address",
    },
    {
      name: "operator",
      type: "address",
      description: "Operator account to check",
    },
    {
      name: "controller",
      type: "address",
      optional: true,
      description:
        "Controller the operator would act for (defaults to the connected account)",
    },
  ],
  read: {
    abi: erc7540Abi,
    function: "isOperator",
    on: "vault",
    expects: "an ERC-7540 vault",
    args: ["controller", "operator"],
    defaults: { controller: connectedAccount },
  },
});
