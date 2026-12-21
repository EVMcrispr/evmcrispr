import { expect, test } from "bun:test";
import { toTransports } from "../../../src/worker/transports";

test("worker reads cannot follow a loopback RPC redirect", async () => {
  let redirected = 0;
  const target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      redirected++;
      return Response.json({ jsonrpc: "2.0", id: 1, result: "0x2a0f1895" });
    },
  });
  const local = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.redirect(target.url, 307),
  });
  try {
    const rpc = toTransports({ 705632405: local.url.origin })[705632405]({
      retryCount: 0,
    });
    await expect(rpc.request({ method: "eth_chainId" })).rejects.toThrow();
    expect(redirected).toBe(0);
  } finally {
    local.stop(true);
    target.stop(true);
  }
});
