import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import { erc20Abi } from "viem";
import type Token from "..";
import { erc20 } from "../erc20";

export default defineReadHelper<Token>({
  name: "allowance",
  inTitles: true,
  batchable: false,
  description: "Allowance an owner has granted to a spender, in base units.",
  returnType: "number",
  args: [
    {
      name: "tokenSymbol",
      type: "token-symbol",
      description: "Token symbol (e.g. `DAI`) or address",
    },
    { name: "owner", type: "address", description: "Owner address" },
    { name: "spender", type: "address", description: "Spender address" },
  ],
  read: {
    abi: erc20Abi,
    function: "allowance",
    on: "tokenSymbol",
    args: ["owner", "spender"],
    resolve: { tokenSymbol: erc20("the native token has no allowances") },
  },
});
