import { getChainNativeCurrency, resolveToken } from "@evmcrispr/module-std";
import { defineValueHelper, knownToBe, read } from "@evmcrispr/sdk/onchain";
import { parseAbi, zeroAddress } from "viem";
import type Token from "..";

const abi = parseAbi(["function symbol() view returns (string)"]);

export default defineValueHelper<Token>({
  name: "symbol",
  inTitles: true,
  description: "Symbol a token reports, looked up by address.",
  compileDescription:
    "The native token has no contract, so it folds to its constant symbol instead of an on-chain read.",
  returnType: "string",
  args: [
    {
      name: "tokenSymbol",
      type: "token-symbol",
      description: "Token address, or a symbol resolved through the token list",
    },
  ],
  resolve: { tokenSymbol: (token, module) => resolveToken(module, token) },
  value: async ({ tokenSymbol: token }, module) =>
    knownToBe(token, zeroAddress)
      ? getChainNativeCurrency(await module.getChain()).symbol
      : read(token, abi, "symbol"),
});
