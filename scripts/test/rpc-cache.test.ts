import { afterEach, describe, expect, it } from "bun:test";
import { atHead, keyOf, type RpcCache, serveRpcCache } from "../rpc-cache";

const A = `0x${"aa".repeat(20)}`;

describe("the cache between the tests' forks and a chain", () => {
  const stops: (() => void)[] = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  /** A chain that counts what it is asked, behind a cache. */
  function chain(
    reply: (method: string, params: any[]) => object,
    ...[head]: [head?: number | undefined]
  ) {
    const asked: string[] = [];
    const node = Bun.serve({
      port: 0,
      async fetch(req) {
        const { method, params } = (await req.json()) as any;
        asked.push(`${method} ${JSON.stringify(params)}`);
        return Response.json({
          jsonrpc: "2.0",
          id: 1,
          ...reply(method, params),
        });
      },
    });
    const cache: RpcCache = serveRpcCache({
      chainId: 1,
      upstream: node.url.href,
      head,
      file: ":memory:",
    });
    stops.push(() => {
      cache.stop();
      void node.stop(true);
    });
    const send = async (body: unknown): Promise<any> =>
      (
        await fetch(cache.url, { method: "POST", body: JSON.stringify(body) })
      ).json();
    const call = (method: string, ...params: unknown[]) =>
      send({ jsonrpc: "2.0", id: 7, method, params });
    return { asked, call, send };
  }

  it("asks once for what is read at a block, also when asked at once", async () => {
    const { asked, call } = chain(() => ({ result: "0x5" }), 100);
    const replies = await Promise.all([
      call("eth_getBalance", A, "0x64"),
      call("eth_getBalance", A.toUpperCase().replace("0X", "0x"), "0x64"),
    ]);
    replies.push(await call("eth_getBalance", A, "0x64"));
    expect(replies).toEqual(
      replies.map(() => ({ jsonrpc: "2.0", id: 7, result: "0x5" })),
    );
    expect(asked).toHaveLength(1);
    await call("eth_getBalance", A, "0x63");
    expect(asked).toHaveLength(2);
  });

  it("retries a rejected simulation by number only while its hash is canonical", async () => {
    const hash = `0x${"ab".repeat(32)}`;
    const error = { code: -32602, message: "invalid params" };
    for (const reorg of ["never", "before", "during"]) {
      let retried = false;
      const { call } = chain((method, [input, at]) => {
        if (method === "eth_getBlockByHash")
          return { result: { hash, number: "0x60" } };
        if (method === "eth_getBlockByNumber" && input === "0x60") {
          const stale = reorg === "before" || (reorg === "during" && retried);
          return { result: { hash: stale ? "0xdead" : hash } };
        }
        if (method === "eth_simulateV1" && at === "0x60") {
          retried = true;
          return { result: [input] };
        }
        return { error };
      }, 100);
      const input = { blockStateCalls: [{ calls: [] }] };
      const reply = await call("eth_simulateV1", input, hash);
      if (reorg === "never") expect(reply.result).toEqual([input]);
      else expect(reply.error).toEqual(error);
      expect(retried).toBe(reorg !== "before");
    }
  });

  it("ends the chain at its head", async () => {
    const { asked, call } = chain(() => ({ result: "0x5" }), 100);
    expect((await call("eth_blockNumber")).result).toBe("0x64");
    await call("eth_getBalance", A, "latest");
    await call("eth_getBalance", A);
    expect(asked).toEqual([`eth_getBalance ["${A}","0x64"]`]);
  });

  it("settles on a latest block when none is given, for every later ask", async () => {
    let latest = 100;
    const { asked, call } = chain(
      (method) => ({
        result:
          method === "eth_blockNumber" ? `0x${(latest++).toString(16)}` : "0x5",
      }),
      undefined,
    );
    expect((await call("eth_blockNumber")).result).toBe("0x64");
    expect((await call("eth_blockNumber")).result).toBe("0x64");
    await call("eth_getBalance", A, "latest");
    expect(asked).toEqual([
      "eth_blockNumber []",
      `eth_getBalance ["${A}","0x64"]`,
    ]);
  });

  it("keeps neither an error, nor a block that is not there yet, nor what is sent", async () => {
    const { asked, call } = chain(
      (method) =>
        method === "eth_getCode"
          ? { error: { code: -32000, message: "busy" } }
          : { result: null },
      100,
    );
    for (let i = 0; i < 2; i++) {
      expect((await call("eth_getCode", A, "0x64")).error.message).toBe("busy");
      await call("eth_getBlockByNumber", "0xffff", false);
      await call("eth_sendRawTransaction", "0x00");
    }
    expect(asked).toHaveLength(6);
  });

  it("asks once for a transaction the chain does not have", async () => {
    const { asked, call } = chain(() => ({ result: null }), 100);
    for (let i = 0; i < 2; i++)
      expect(await call("eth_getTransactionReceipt", "0x12")).toEqual({
        jsonrpc: "2.0",
        id: 7,
        result: null,
      });
    expect(asked).toHaveLength(1);
  });

  it("answers a batch in its order", async () => {
    const { send } = chain((_, [, slot]) => ({ result: slot }), 100);
    const batch = ["0x1", "0x2"].map((slot, id) => ({
      jsonrpc: "2.0",
      id,
      method: "eth_getStorageAt",
      params: [A, slot, "latest"],
    }));
    expect(await send(batch)).toEqual([
      { jsonrpc: "2.0", id: 0, result: "0x1" },
      { jsonrpc: "2.0", id: 1, result: "0x2" },
    ]);
  });

  it("keeps logs of a closed range only", () => {
    const logs = (filter: object) => ({
      method: "eth_getLogs",
      params: [filter],
    });
    expect(keyOf(logs({ fromBlock: "0x1", toBlock: "0x2" }))).toBeDefined();
    expect(
      keyOf(logs({ fromBlock: "0x1", toBlock: "latest" })),
    ).toBeUndefined();
    expect(keyOf(logs({ fromBlock: "0x1" }))).toBeUndefined();
    expect(atHead(logs({ fromBlock: "0x1" }), "0x64").params).toEqual([
      { fromBlock: "0x1", toBlock: "0x64" },
    ]);
  });
});
