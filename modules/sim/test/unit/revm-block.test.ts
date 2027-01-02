import "../setup";
import { beforeEach, describe, expect, it } from "bun:test";
import {
  type Address,
  createPublicClient,
  type Hex,
  type PublicClient,
  parseEther,
  toHex,
} from "viem";
import type { SimBackend } from "../../src/lib/backend";
import { createRevmBackend } from "../../src/lib/revm-backend";
import { BLOCK_GATED, BLOCK_GATED_BYTECODE } from "../fixtures/test-composer";

/** Several transactions in one Revm block, and their traces: what a fork
 *  composer is given. The upstream is a chain with nothing on it. */

const SENDER: Address = "0x00000000000000000000000000000000000a11ce";
const OPERATOR: Address = "0x000000000000000000000000000000000000093e";
const LOGGER: Address = "0x0000000000000000000000000000000000106106";
/** Logs nothing but that it ran: LOG0 of no bytes. */
const LOGS: Hex = "0x5f5fa000";
/** Keeps its first calldata word at slot 0, unless it was there: reverts. */
const ONCE: Address = "0x000000000000000000000000000000000000011e";
const ONCE_CODE: Hex = "0x5f54600a575f355f55005b5f5ffd";

/** On the chain itself: reads its slot 0. */
const COLD: Address = "0x0000000000000000000000000000000000c01d0c";

const asked: { method: string; params: unknown[] }[] = [];

function upstream() {
  return Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json();
      const answer = ({ id, method, params }: any) => {
        asked.push({ method, params });
        const result =
          method === "eth_getBlockByNumber"
            ? {
                number: "0x64",
                timestamp: "0x3e8",
                gasLimit: "0x1c9c380",
                baseFeePerGas: "0x7",
                hash: toHex(100, { size: 32 }),
              }
            : method === "eth_getCode"
              ? params[0] === COLD
                ? "0x5f545000"
                : "0x"
              : method === "eth_getStorageAt"
                ? toHex(0, { size: 32 })
                : method === "eth_getBalance" ||
                    method === "eth_getTransactionCount" ||
                    method === "eth_blobBaseFee"
                  ? "0x0"
                  : null;
        return { jsonrpc: "2.0", id, result };
      };
      return Response.json(
        Array.isArray(body) ? body.map(answer) : answer(body),
      );
    },
  });
}

describe("Revm Backend > several transactions in one block", () => {
  let backend: SimBackend;
  let client: PublicClient;
  const cheat = (method: string, ...params: unknown[]) =>
    backend.handleAction({ type: "rpc", method: `revm_${method}`, params });
  const gated = { to: BLOCK_GATED, data: "0x01", from: SENDER, chainId: 1 };
  const opens = { to: BLOCK_GATED, data: "0x", from: OPERATOR, chainId: 1 };

  beforeEach(async () => {
    const server = upstream();
    server.unref();
    asked.length = 0;
    backend = await createRevmBackend({
      upstreamRpcUrl: server.url.href,
      blockNumber: 100,
      chainId: 1,
    });
    client = createPublicClient({ transport: backend.transport, cacheTime: 0 });
    await cheat("setCode", BLOCK_GATED, BLOCK_GATED_BYTECODE);
    await cheat("setCode", LOGGER, LOGS);
    await cheat("setCode", ONCE, ONCE_CODE);
  });

  it("gives them one header, and each its place in it", async () => {
    const log = { to: LOGGER, data: "0x", chainId: 1 } as const;
    const made = await backend.runBlock!([
      { ...log, from: OPERATOR },
      opens as any,
      gated as any,
      { ...log, from: SENDER },
    ]);
    expect(made.map(({ receipt }) => receipt.status)).toEqual(
      Array(4).fill("success"),
    );
    expect(made.map(({ receipt }) => receipt.blockNumber)).toEqual(
      Array(4).fill(101n),
    );
    expect(made.map(({ receipt }) => receipt.transactionIndex)).toEqual([
      0, 1, 2, 3,
    ]);
    const last = await client.getTransactionReceipt({
      hash: made[3].receipt.transactionHash,
    });
    expect(last.logs[0].logIndex).toBe(1);
    expect(last.cumulativeGasUsed).toBe(
      made.reduce((sum, { receipt }) => sum + receipt.gasUsed!, 0n),
    );
    const block = await client.getBlock();
    expect(block.number).toBe(101n);
    expect(block.transactions).toHaveLength(4);
    // Ordinary transactions go on, a block each.
    const next = await backend.handleAction(opens as any);
    expect(next!.blockNumber).toBe(102n);
  });

  it("runs each once, however much state a later one has to fetch", async () => {
    const made = await backend.runBlock!([
      { to: ONCE, data: toHex(1, { size: 32 }), from: OPERATOR, chainId: 1 },
      // An account of its own to fetch, after the first one ran.
      { to: SENDER, from: "0x00000000000000000000000000000000000c01d0" },
    ] as any);
    expect(made.map(({ receipt }) => receipt.status)).toEqual([
      "success",
      "success",
    ]);
    expect(await client.getTransactionCount({ address: OPERATOR })).toBe(1);
  });

  it("includes one that fails, with why in its trace", async () => {
    const [{ receipt, trace }] = await backend.runBlock!([gated as any]);
    expect(receipt.status).toBe("reverted");
    expect(trace.error).toBe("execution reverted");
    expect(trace.to?.toLowerCase()).toBe(BLOCK_GATED);
    expect(await client.getBlockNumber()).toBe(101n);
  });

  it("keeps none of them when one is refused", async () => {
    await expect(
      backend.runBlock!([opens as any, { ...gated, value: 5n } as any]),
    ).rejects.toThrow("the transaction sends");
    expect(await client.getBlockNumber()).toBe(100n);
    expect(await client.getTransactionCount({ address: OPERATOR })).toBe(0);
    expect(
      BigInt(
        (await client.getStorageAt({
          address: BLOCK_GATED,
          slot: "0x0",
        }))!,
      ),
    ).toBe(0n);
  });

  it("does not fetch again what an undone block fetched", async () => {
    const reads = { to: COLD, data: "0x01", from: SENDER, chainId: 1 } as any;
    const undo = await backend.snapshot();
    await backend.runBlock!([reads]);
    await undo();
    const before = asked.length;
    expect(before).toBeGreaterThan(0);
    await backend.runBlock!([reads]);
    expect(asked.slice(before)).toEqual([]);
  });

  it("traces a call, with accounts as they are only for it", async () => {
    const trace = (await client.request({
      method: "debug_traceCall" as any,
      params: [
        { from: SENDER, to: LOGGER, value: toHex(parseEther("1")) },
        "latest",
        {
          tracer: "callTracer",
          stateOverrides: {
            [SENDER]: { balance: toHex(parseEther("1")) },
            [LOGGER]: { code: "0x5f5ffd" },
          },
        },
      ] as any,
    })) as any;
    expect(trace.type).toBe("CALL");
    expect(trace.error).toBe("execution reverted");
    expect(BigInt(trace.value)).toBe(parseEther("1"));
    expect(await client.getCode({ address: LOGGER })).toBe(LOGS);
    expect(await client.getBalance({ address: SENDER })).toBe(0n);
    expect(await client.getBlockNumber()).toBe(100n);
  });
});
