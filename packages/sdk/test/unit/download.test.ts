import { afterAll, expect, it } from "bun:test";
import { download } from "../../src/utils/artifacts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Sends a byte every 40 ms: ten of them, or two and then nothing. */
const service = Bun.serve({
  port: 0,
  idleTimeout: 0,
  fetch({ url }) {
    const { pathname } = new URL(url);
    if (pathname === "/silent") return new Promise<Response>(() => {});
    if (pathname === "/missing")
      return new Response("no", { status: 404, statusText: "Not Found" });
    const stops = pathname === "/stops";
    return new Response(
      new ReadableStream({
        async start(body) {
          for (let i = 0; i < (stops ? 2 : 10); i++) {
            body.enqueue(new Uint8Array([i]));
            await sleep(40);
          }
          if (!stops) body.close();
        },
      }),
    );
  },
});
afterAll(() => void service.stop(true));

const get = (path: string) =>
  download(`${service.url}${path}`, "the file", undefined, 200);

it("takes as long as it needs while something arrives", async () => {
  expect((await get("slow")).length).toBe(10);
});

it("gives up when nothing arrives, at first or midway", async () => {
  for (const path of ["silent", "stops"])
    await expect(get(path)).rejects.toThrow(
      `network error fetching the file (${service.url}${path}): nothing arrived for 0.2 s`,
    );
});

it("says what the server answered when it has no file", async () => {
  await expect(get("missing")).rejects.toThrow(
    `404 Not Found fetching the file (${service.url}missing)`,
  );
});
