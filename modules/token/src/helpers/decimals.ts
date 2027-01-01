import { getChainNativeCurrency, resolveToken } from "@evmcrispr/module-std";
import { Num } from "@evmcrispr/sdk";
import { defineValueHelper, knownToBe, read } from "@evmcrispr/sdk/onchain";
import { parseAbi, zeroAddress } from "viem";
import type Token from "..";

// Read as the number it is: checking for a uint8 costs a call on-chain.
const abi = parseAbi(["function decimals() view returns (uint256)"]);

export default defineValueHelper<Token>({
  name: "decimals",
  inTitles: true,
  description: "Number of decimals of a token.",
  returnType: "number",
  args: [
    {
      name: "tokenSymbol",
      type: "token-symbol",
      description: "Token symbol (e.g. `DAI`) or address",
    },
  ],
  resolve: { tokenSymbol: (token, module) => resolveToken(module, token) },
  value: async ({ tokenSymbol: token }, module) =>
    knownToBe(token, zeroAddress)
      ? Num(getChainNativeCurrency(await module.getChain()).decimals)
      : read(token, abi, "decimals"),
});
