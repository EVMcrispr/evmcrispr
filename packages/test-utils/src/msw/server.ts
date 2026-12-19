import type { RequestHandler } from "msw";
import { setupServer } from "msw/node";
import { blockscoutHandlers } from "./blockscout";
import { contractApiHandlers } from "./contract-api";
import { etherscanHandlers } from "./etherscan";
import { sourcifyHandlers } from "./sourcify";
import { tokenlistHandlers } from "./tokenlist";

export type { RequestHandler } from "msw";
// Re-export msw utilities for handler authoring
export { HttpResponse, http, passthrough } from "msw";

export const sharedHandlers = [
  ...etherscanHandlers,
  ...blockscoutHandlers,
  ...contractApiHandlers,
  ...sourcifyHandlers,
  ...tokenlistHandlers,
];

/**
 * Creates an MSW server with shared handlers (etherscan, blockscout, the
 * EVMcrispr API's contract routes, Sourcify) plus any additional handlers
 * passed in. Each module can compose its own server by passing
 * module-specific handlers.
 */
export function createTestServer(...additionalHandlers: RequestHandler[]) {
  const server = setupServer(...sharedHandlers, ...additionalHandlers);
  const { listen, close } = server;
  let real: typeof fetch | undefined;
  server.listen = (options) => {
    real ??= globalThis.fetch;
    listen.call(server, options);
    const mocked = globalThis.fetch;
    const direct = real;
    // Most requests of a run are for its own node. Matching each against
    // every handler costs more than the node takes to answer.
    globalThis.fetch = Object.assign(
      ((input, init) =>
        isLocal(input) && !server.listHandlers().some(mocksLocal)
          ? direct(input, init)
          : mocked(input, init)) as typeof fetch,
      mocked,
    );
  };
  server.close = () => {
    close.call(server);
    if (real) globalThis.fetch = real;
    real = undefined;
  };
  return server;
}

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1)[:/]/;

function isLocal(input: Parameters<typeof fetch>[0]): boolean {
  return LOCAL.test(input instanceof Request ? input.url : String(input));
}

/** Whether a handler may be for a node on this machine. */
function mocksLocal(handler: object): boolean {
  const path = (handler as { info?: { path?: unknown } }).info?.path;
  if (path instanceof RegExp) return /localhost|127/.test(path.source);
  return typeof path === "string" && (LOCAL.test(path) || /^[*/]/.test(path));
}

// Export a pre-configured server with only shared handlers
export const server = createTestServer();
