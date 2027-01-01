import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import { erc20Abi } from "viem";
import type Token from "..";
import { erc20 } from "../erc20";

export default defineReadHelper<Token>({
  name: "totalSupply",
  inTitles: true,
  batchable: false,
  description: "Total supply of a token, in base units.",
  returnType: "number",
  args: [
    {
      name: "tokenSymbol",
      type: "token-symbol",
      description: "Token symbol (e.g. `DAI`) or address",
    },
  ],
  read: {
    abi: erc20Abi,
    function: "totalSupply",
    on: "tokenSymbol",
    resolve: { tokenSymbol: erc20("the native token has no total supply") },
  },
});
