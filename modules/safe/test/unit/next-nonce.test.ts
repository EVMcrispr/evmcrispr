import { afterAll, expect, it } from "bun:test";
import type { PublicClient } from "viem";
import type Safe from "../../src";
import { getNextNonce } from "../../src/utils/txService";

// A proposal takes the nonce after the last one queued. Guessing it while
// the service is down would make it compete with a queued transaction.

const safe = "0x00000000000000000000000000000000000000aa";
const client = { readContract: async () => 7n } as unknown as PublicClient;

let answer: () => Response;
const server = Bun.serve({ port: 0, fetch: () => answer() });
afterAll(() => server.stop(true));

const next = (serviceUrl: string | undefined = server.url.href, chainId = 1) =>
  getNextNonce(
    {
      getConfigBinding: (key: string) =>
        key === "serviceUrl" ? serviceUrl : undefined,
      offchain: { get: () => undefined },
    } as unknown as Safe,
    client,
    chainId,
    safe,
  );

it("follows the last queued transaction", async () => {
  answer = () => Response.json({ results: [{ nonce: 9 }] });
  expect(await next()).toBe(10n);
});

it("is the Safe's own when the service does not know the Safe", async () => {
  answer = () => new Response("", { status: 404 });
  expect(await next()).toBe(7n);
});

it("is the Safe's own on a chain without a service", async () => {
  expect(await next("", 424_242)).toBe(7n);
});

it("is not guessed when the service fails", async () => {
  answer = () => new Response("busy", { status: 503 });
  await expect(next()).rejects.toThrow("which nonces");
});
