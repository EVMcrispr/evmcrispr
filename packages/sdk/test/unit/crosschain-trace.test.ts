import { describe, expect, it } from "bun:test";
import type { Address } from "viem";
import { registerChains } from "../../src/utils/chains";
import { tracesCrossChainProxy } from "../../src/utils/gateway";

const CHAIN = 987_701;
const REGISTRY = "0x00000000000000000000000000000000000000f0";
const PROXY = "0x00000000000000000000000000000000000000aa";
const BRIDGE = "0x00000000000000000000000000000000000000bb";
const TOKEN = "0x00000000000000000000000000000000000000cc";
const me = "0x00000000000000000000000000000000000000dd";

registerChains({
  key: "unitTraced",
  id: CHAIN,
  name: "Unit Traced",
  rpcUrl: "http://127.0.0.1:9",
  gateway: "https://gateway.example",
  crossChainRegistry: REGISTRY,
});

const traces = (trace: unknown, chainId = CHAIN) => {
  const asked: string[] = [];
  const answer = tracesCrossChainProxy(
    chainId,
    {
      request: async () => {
        if (trace instanceof Error) throw trace;
        return trace;
      },
      readContract: async ({ args: [address] }: { args: [Address] }) => {
        asked.push(address);
        return [address === PROXY, 0n];
      },
    } as any,
    { from: me, to: BRIDGE },
  );
  return answer.then((needed) => ({ needed, asked }));
};
const failed = (to: string, calls: object[] = []) => ({
  to,
  error: "execution reverted",
  output: "0x12345678",
  calls,
});
const rpcError = (code: number, message = "no") =>
  Object.assign(new Error(message), { code });

describe("whether a transaction fails for want of a composer", () => {
  it("is so when the call that failed it was to another chain's proxy", async () => {
    expect((await traces(failed(BRIDGE, [failed(PROXY)]))).needed).toBe(true);
    expect((await traces(failed(BRIDGE, [failed(TOKEN)]))).needed).toBe(false);
  });

  it("asks the registry about what the transaction calls only once it fails", async () => {
    expect(await traces({ to: BRIDGE, calls: [{ to: PROXY }] })).toEqual({
      needed: false,
      asked: [],
    });
    // The transaction's own target was asked about before.
    expect((await traces(failed(BRIDGE, [failed(TOKEN)]))).asked).toEqual([
      TOKEN,
    ]);
  });

  it("cannot say on an RPC that does not trace", async () => {
    for (const error of [
      rpcError(-32601),
      rpcError(-32004),
      rpcError(-32000, "the method debug_traceCall does not exist"),
      rpcError(-32000, "method debug_traceCall is not supported"),
    ])
      expect((await traces(error)).needed, error.message).toBe("untraceable");
    expect((await traces(rpcError(-32000, "header not found"))).needed).toBe(
      false,
    );
  });

  it("is never so on a chain without a registry", async () => {
    expect((await traces(failed(BRIDGE, [failed(PROXY)]), 1)).needed).toBe(
      false,
    );
  });
});
