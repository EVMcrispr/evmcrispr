import "../setup";
import { expect, it } from "bun:test";
import { createPublicClient } from "viem";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { describeBackendSuite } from "./backend-suite";

describeBackendSuite(
  "EthereumJS Backend (unit)",
  "ethereumjs",
  createEthereumJSBackend,
);

for (const mode of ["estimate", "send"] as const) {
  it(`discards every open call frame on upstream failure (${mode})`, async () => {
    const from = "0x00000000000000000000000000000000000a5106";
    const to = "0x00000000000000000000000000000000000a5107";
    let readDuringCall: (() => Promise<bigint>) | undefined;
    let observed: Promise<bigint> | undefined;
    const upstream = Bun.serve({
      port: 0,
      async fetch(req) {
        const { id, method, params } = (await req.json()) as {
          id: number;
          method: string;
          params: string[];
        };
        let result: unknown = "0x0";
        if (method === "eth_getBlockByNumber")
          result = { number: "0x0", timestamp: "0x1", gasLimit: "0x1c9c380" };
        if (method === "eth_getCode")
          result = params[0] === to ? "0x600760005560015400" : "0x";
        if (method === "eth_getStorageAt") {
          // Store 7 in slot 0, then fail while reading slot 1.
          if (BigInt(params[1]) === 1n) {
            observed ??= readDuringCall?.();
            return Response.json({
              jsonrpc: "2.0",
              id,
              error: { code: -32000, message: "missing slot" },
            });
          }
          result = `0x${"00".repeat(32)}`;
        }
        return Response.json({ jsonrpc: "2.0", id, result });
      },
    });
    try {
      const backend = await createEthereumJSBackend({
        upstreamRpcUrl: upstream.url.href,
        blockNumber: 0,
        chainId: 100,
      });
      const client = createPublicClient({
        transport: backend.transport,
        cacheTime: 0,
      });
      readDuringCall = async () =>
        BigInt((await client.getStorageAt({ address: to, slot: "0x0" }))!);
      const operation =
        mode === "estimate"
          ? client.estimateGas({ account: from, to })
          : backend.handleAction({ from, to, nonce: 11 });
      await expect(operation).rejects.toThrow(/missing slot/);
      expect(await observed).toBe(0n);
      expect(await client.getTransactionCount({ address: from })).toBe(0);
      expect(await readDuringCall()).toBe(0n);
    } finally {
      upstream.stop(true);
    }
  });
}
