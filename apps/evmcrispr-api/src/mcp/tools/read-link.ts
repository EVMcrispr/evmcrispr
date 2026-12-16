import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readLink } from "evmcrispr/tools/read-link";
import { z } from "zod";

export function registerReadLink(server: McpServer): void {
  server.registerTool(
    "evmcrispr_read_link",
    {
      title: "Read Shared EVML Link",
      description:
        "Read the EVML script behind an EVMcrispr share link (https://<host>/#/<cid>#<key>), such as one made by evmcrispr_create_link or shared from the terminal. The pin is fetched from IPFS, checked against its CID, and decrypted with the key in the link's fragment, so pass the full link including everything after the last #. Returns the title and the script; for an exported space, its current script.",
      inputSchema: {
        link: z
          .string()
          .max(2048)
          .describe(
            "The share link, or <cid>#<key>, or a bare CID for an unencrypted pin",
          ),
        key: z
          .string()
          .max(64)
          .optional()
          .describe("The decryption key, when the link does not carry it"),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      const result = await readLink(args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );
}
