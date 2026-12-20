import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { SOLC_SHA256 } from "../../src/utils/solcHashes";
import { fetchReleaseList, loadCompiler } from "../../src/utils/solcLoader";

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
      return new Response(JSON.stringify(LIST));
    }) as unknown as typeof fetch);
    await expect(fetchReleaseList()).rejects.toThrow("network down");
    expect((await fetchReleaseList()).releases).toEqual({
      "0.8.30": "0.8.30+commit.73712a01",
    });
    expect(calls).toBe(2);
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
