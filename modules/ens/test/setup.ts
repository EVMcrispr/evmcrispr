import { registerAllModules } from "@evmcrispr/test-utils/evml";
import {
  createTestServer,
  HttpResponse,
  http,
} from "@evmcrispr/test-utils/msw/server";

registerAllModules();

// Create and start MSW server
export const server = createTestServer(
  // Where vitalik.eth keeps its avatar: up or not, the tests do not wait.
  http.head(
    "https://euc.li/*",
    () => new HttpResponse(null, { headers: { "Content-Type": "image/png" } }),
  ),
);
server.listen({ onUnhandledRequest: "bypass" });
