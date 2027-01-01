import { getChainNativeCurrency, resolveToken } from "@evmcrispr/module-std";
import { Num } from "@evmcrispr/sdk";
import { defineValueHelper, eq, read, when } from "@evmcrispr/sdk/onchain";
import { parseAbi, zeroAddress } from "viem";

// Read as the number it is: checking for a uint8 costs a call on-chain.
const abi = parseAbi(["function decimals() view returns (uint256)"]);

export default defineValueHelper({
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
  resolve: {
    tokenSymbol: (token, module) => resolveToken(module, String(token)),
  },
  value: async ({ tokenSymbol: token }, module) =>
    when(
      eq(token, zeroAddress),
      Num(getChainNativeCurrency(await module.getChain()).decimals),
      read(token, abi, "decimals"),
    ),
});
