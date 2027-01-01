import assert from "node:assert/strict";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Hex } from "viem";
import type { NativeAdapter } from "../../../accounts/src/native-types";
import type { Session } from "./operator";

// One operator instance, one pinned session. No generic forwarding or signing.
export function serveSession(session: Session, port: number, origin?: string) {
  if (origin)
    assert(
      /^http:\/\/(127\.0\.0\.1|localhost):[1-9]\d{0,4}$/.test(origin) &&
        new URL(origin).origin === origin,
    );
  const { sessionId, genesisHash } = session.info();
  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 65536,
    idleTimeout: 120,
    async fetch(req, listener) {
      const forbidden = () => new Response(null, { status: 403 });
      const from = req.headers.get("origin");
      if (
        req.headers.get("host") !== `127.0.0.1:${listener.port}` ||
        new URL(req.url).pathname !== "/" ||
        (from !== null && from !== origin)
      )
        return forbidden();
      const headers = new Headers({
        "cache-control": "no-store",
        vary: "Origin",
      });
      headers.set("X-Frames-Session", sessionId);
      headers.set("access-control-expose-headers", "X-Frames-Session");
      if (from) {
        headers.set("access-control-allow-origin", from);
        headers.set("access-control-allow-methods", "POST");
        headers.set(
          "access-control-allow-headers",
          "authorization, content-type",
        );
        headers.set("access-control-allow-private-network", "true");
      }
      if (req.method === "OPTIONS")
        return new Response(null, { status: 204, headers });
      if (
        req.method !== "POST" ||
        req.headers.get("content-type")?.split(";")[0] !== "application/json"
      )
        return forbidden();
      let id: unknown = null;
      try {
        const body = await req.json();
        assert(
          body.jsonrpc === "2.0" &&
            (typeof body.id === "number" || typeof body.id === "string"),
        );
        id = body.id;
        const { method, params = [] } = body;
        assert(typeof method === "string" && Array.isArray(params));
        let result: unknown;
        switch (method) {
          case "native_info":
            assert(params.length === 1 && params[0] === sessionId);
            result = session.info();
            break;
          case "native_prepare":
            assert(params.length === 1);
            result = await session.prepare(params[0]);
            break;
          case "native_commit": {
            const auth = Buffer.from(req.headers.get("authorization") ?? "");
            if (
              auth.length !== expected.length ||
              !timingSafeEqual(auth, expected)
            )
              return forbidden();
            assert(
              params.length === 2 &&
                typeof params[1] === "string" &&
                /^0x[0-9a-f]{64}$/.test(params[1]),
            );
            result = await session.commit(
              params[0],
              params[1] as Hex,
              req.signal,
            );
            break;
          }
          case "native_receipt":
            assert(
              params.length === 1 &&
                params[0].sessionId === sessionId &&
                Number.isSafeInteger(params[0].revision),
            );
            result = session.lookup(params[0]);
            break;
          default:
            result = await session.read(method, params);
        }
        return Response.json({ jsonrpc: "2.0", id, result }, { headers });
      } catch (error) {
        const reverted = (error as { code?: number })?.code === 3;
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: {
              code: reverted ? 3 : -32000,
              message: reverted
                ? "execution reverted"
                : "Local Frames request refused",
            },
          },
          { headers },
        );
      }
    },
  });
  const adapter: NativeAdapter = {
    config: {
      format: "native-local",
      sessionId,
      rpcUrl: `http://127.0.0.1:${server.port}`,
      deployment: { chainId: 31337, genesisHash },
    },
    token,
  };
  return { server, adapter };
}
