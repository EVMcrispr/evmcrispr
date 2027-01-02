import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { SOLC_SHA256 } from "../../src/utils/solcHashes";
import {
  fetchReleaseList,
  instantiateInWorker,
  loadCompiler,
} from "../../src/utils/solcLoader";

const LIST = {
  releases: { "0.8.30": "soljson-v0.8.30+commit.73712a01.js" },
};

describe("Contracts > utils > the solc release list", () => {
  afterEach(() => {
    (
      globalThis.fetch as unknown as { mockRestore?: () => void }
    ).mockRestore?.();
  });

  it("is fetched again after a network error, not remembered as one", async () => {
    let calls = 0;
    spyOn(globalThis, "fetch").mockImplementation((async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("network down");
      if (calls === 2)
        return Response.json({
          releases: { "0.8.26": LIST.releases["0.8.30"] },
        });
      return new Response(JSON.stringify(LIST));
    }) as unknown as typeof fetch);
    await expect(fetchReleaseList()).rejects.toThrow("network down");
    await expect(fetchReleaseList()).rejects.toThrow("release list");
    expect((await fetchReleaseList()).releases).toEqual({
      "0.8.30": "0.8.30+commit.73712a01",
    });
    expect(calls).toBe(3);
  });

  it("says what it was downloading when the compiler is cut off midway", async () => {
    // What a browser gives when the connection drops after the headers.
    spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(
          new ReadableStream({
            start: (body) => body.error(new TypeError("network error")),
          }),
        )) as unknown as typeof fetch,
    );
    const version = Object.keys(SOLC_SHA256)[0];
    await expect(loadCompiler(version)).rejects.toThrow(
      `fetching solc v${version}`,
    );
  });
});

describe("the browser compiler worker", () => {
  const original = globalThis.Worker;
  let worker: FakeWorker;
  class FakeWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: (event: { message: string }) => void;
    onmessageerror?: () => void;
    stopped = false;
    constructor() {
      worker = this;
    }
    postMessage() {}
    terminate() {
      this.stopped = true;
    }
  }

  afterEach(() => {
    globalThis.Worker = original;
  });

  it("rejects initialization if the browser blocks the worker", async () => {
    globalThis.Worker = FakeWorker as unknown as typeof Worker;
    const starting = instantiateInWorker("", () => {});
    worker.onerror?.({ message: "blocked" });
    await expect(Promise.race([starting, Bun.sleep(50)])).rejects.toThrow(
      "blocked",
    );
    expect(worker.stopped).toBe(true);
  });

  it("rejects every pending request and retires a broken compiler", async () => {
    globalThis.Worker = FakeWorker as unknown as typeof Worker;
    let discarded = 0;
    const starting = instantiateInWorker("", () => {
      discarded++;
    });
    worker.onmessage?.({ data: { id: 0, ok: true } });
    const compile = await starting;
    const requests = Promise.allSettled([compile("one"), compile("two")]);
    worker.onmessageerror?.();
    const results = await Promise.race([
      requests,
      Bun.sleep(50).then(() => []),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(discarded).toBe(1);
    expect(worker.stopped).toBe(true);
    await expect(compile("later")).rejects.toThrow("worker");
  });
});
