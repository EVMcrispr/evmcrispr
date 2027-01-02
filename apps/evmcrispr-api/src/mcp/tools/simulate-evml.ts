import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { simulateEvml } from "evmcrispr/tools/simulate-evml";
import { z } from "zod";

export function registerSimulateEvml(server: McpServer): void {
  server.registerTool(
    "evmcrispr_simulate_evml",
    {
      title: "Simulate EVML Script",
      description:
        "Execute an EVML script in a simulated fork (Revm/WASM backend). This is how you run any EVML command or helper discovered via evmcrispr_list_modules / evmcrispr_describe_module: write a script using them (with `load <module>` for non-std modules) and simulate it. Returns execution logs and success status. The whole script runs in the simulation as it is written, so it needs no `sim:fork` of its own; one it has is undone when its block ends. `sim:` commands need `load sim`.",
      inputSchema: {
        script: z.string().describe("The EVML script to simulate"),
        chainId: z
          .number()
          .optional()
          .describe("Target chain ID (default: 1 for Ethereum mainnet)"),
        blockNumber: z
          .number()
          .optional()
          .describe("Block number to fork from (default: latest)"),
        from: z
          .string()
          .optional()
          .describe("Address to impersonate as sender (0x...)"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    // The server picks the RPC for each chain: a caller-supplied URL would
    // make it send requests wherever the caller points it.
    async ({ script, chainId, blockNumber, from }) => {
      const result = await simulateEvml({
        script,
        chainId,
        blockNumber,
        from,
        using: "revm",
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );
}
