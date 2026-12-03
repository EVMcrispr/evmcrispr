import type { ConfigDef } from "@evmcrispr/sdk";

// Literal-only declarations: docs generation parses this file from source.
export const configs: ConfigDef[] = [
  {
    name: "deloraApiKey",
    type: "string",
    description: "API key for the Delora swap venue.",
  },
  {
    name: "uniswapApiKey",
    type: "string",
    description:
      "API key for the UniswapAPI swap venue (Uniswap's Trading API), from the Uniswap developer portal.",
  },
];
