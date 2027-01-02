import { getChainNativeCurrency, resolveToken } from "@evmcrispr/module-std";
import { text } from "@evmcrispr/sdk";
import { defineValueHelper, eq, read, when } from "@evmcrispr/sdk/onchain";
import { parseAbi, zeroAddress } from "viem";

const abi = parseAbi(["function symbol() view returns (string)"]);

export default defineValueHelper({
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
  resolve: {
    tokenSymbol: (token, module) => resolveToken(module, String(token)),
  },
  value: async ({ tokenSymbol: token }, module) =>
    when(
      eq(token, zeroAddress),
      text(getChainNativeCurrency(await module.getChain()).symbol),
      read(token, abi, "symbol"),
    ),
});
