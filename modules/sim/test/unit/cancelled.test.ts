import { describe, expect, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import { getAddress, pad } from "viem";
import { rpcFetch } from "../../src/lib/backend";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../src/lib/revm-backend";
import { server } from "../setup";

// Stopping a run stops its simulation: what it was waiting for, and what it
// would have asked next.

const NODE = "http://cancelled.test/node";
const SENDER = getAddress("0x00000000000000000000000000000000000a11ce");
const COUNTER = getAddress("0x00000000000000000000000000000000c0fe0001");
// Returns what slot 1 holds.
const CODE = "0x60015460005260206000f3";

/** A node that answers at once, but calls `onStorage` and never answers
 *  when a slot is read. */
function node(onStorage: () => void) {
  const asked: string[] = [];
  const answers: Record<string, unknown> = {
    eth_blockNumber: "0x64",
    eth_getBlockByNumber: {
      number: "0x64",
      timestamp: "0x1000",
      hash: pad("0x64"),
    },
    eth_getBalance: "0xde0b6b3a7640000",
    eth_getTransactionCount: "0x0",
  };
  const answer = ({ id, method, params }: any) => {
    asked.push(method);
    const result =
      method === "eth_getCode"
        ? getAddress(params[0]) === COUNTER
          ? CODE
          : "0x"
        : answers[method];
    return result === undefined
      ? {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "method not found" },
        }
      : { jsonrpc: "2.0", id, result };
  };
  server.use(
    http.post(NODE, async ({ request }) => {
      const body = (await request.json()) as any;
      const items = [body].flat();
      if (items.some((i) => i.method === "eth_getStorageAt")) {
        onStorage();
        await new Promise(() => {});
      }
      return HttpResponse.json(
        Array.isArray(body) ? items.map(answer) : answer(body),
      );
    }),
  );
  return asked;
}

const call: Action = { from: SENDER, to: COUNTER, data: "0x" } as Action;

for (const [name, create] of [
  ["revm", createRevmBackend],
  ["ethereumjs", createEthereumJSBackend],
] as const) {
  describe(`a cancelled simulation (${name})`, () => {
    const start = async (onStorage: () => void = () => {}) => {
      const stop = new AbortController();
      const asked = node(() => onStorage());
      const backend = await create({
        upstreamRpcUrl: NODE,
        chainId: 100,
        signal: stop.signal,
      });
      return { stop, asked, backend };
    };

    it("stops waiting for the node", async () => {
      let reading!: () => void;
      const reached = new Promise<void>((resolve) => {
        reading = resolve;
      });
      const { stop, backend } = await start(() => reading());
      const run = backend.handleAction(call);
      await reached;
      stop.abort();
      await expect(run).rejects.toThrow("Execution cancelled");
    });

    it("runs no further transaction", async () => {
      const { stop, asked, backend } = await start();
      stop.abort();
      asked.length = 0;
      await expect(backend.handleAction(call)).rejects.toThrow(
        "Execution cancelled",
      );
      expect(asked).toEqual([]);
    });
  });
}

it("tells a cancelled request from one the node never answered", async () => {
  node(() => {});
  const read = (signal?: AbortSignal) =>
    rpcFetch(NODE, "eth_getStorageAt", [], signal, 20);
  await expect(read()).rejects.toThrow("timed out");
  await expect(read(AbortSignal.abort())).rejects.toThrow(
    "Execution cancelled",
  );
});
