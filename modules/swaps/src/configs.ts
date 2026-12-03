import type { ConfigDef } from "@evmcrispr/sdk";

// Literal-only declarations: docs generation parses this file from source.
export const configs: ConfigDef[] = [
  {
    name: "uniswapApiKey",
    type: "string",
    description:
      "API key for Uniswap's Trading API, which @swaps:uniswapRoute asks for a route, from the Uniswap developer portal.",
  },
];
