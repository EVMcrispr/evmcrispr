import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  collectSources,
  resolveSource,
  type SourceLanguage,
} from "../../src/utils/sources";

const LANG: SourceLanguage = {
  errorPrefix: "@lang: ",
  link: "import",
  statement: /import "([^"]+)";/g,
  inlineHint: "host it at a URL",
  examplePackage: "some-lib",
};

describe("resolveSource", () => {
  const resolve = (path: string, from: string) =>
    resolveSource(path, from, LANG);

  it("names a file by its URL or its path in a package", () => {
    expect(resolve("https://x.test/a", "main")).toBe("https://x.test/a");
    expect(resolve("lib@1.0.0/./src/a", "main")).toBe("lib@1.0.0/src/a");
    expect(resolve("./lib/a", "https://x.test/dir/main")).toBe(
      "https://x.test/dir/lib/a",
    );
    expect(resolve("../b", "lib@1.0.0/src/sub/a")).toBe("lib@1.0.0/src/b");
  });

  it("refuses a relative path that leads nowhere", () => {
    expect(() => resolve("./a", "main")).toThrow(
      '@lang: relative import "./a" is not supported in inline source — host it at a URL',
    );
    expect(() => resolve("../../../etc/passwd", "lib/src/a")).toThrow(
      "@lang: import path escapes its package root",
    );
  });
});

describe("collectSources", () => {
  let served: Record<string, string> = {};
  const serve = (files: Record<string, string>) => {
    served = files;
    return spyOn(globalThis, "fetch").mockImplementation((async (
      url: string,
    ) =>
      url in served
        ? new Response(served[url])
        : new Response(null, {
            status: 404,
            statusText: "Not Found",
          })) as unknown as typeof fetch);
  };
  afterEach(() => {
    (
      globalThis.fetch as unknown as { mockRestore?: () => void }
    ).mockRestore?.();
  });
  const collect = (source: string, onFetch?: (name: string) => void) =>
    collectSources({ name: "main", source }, LANG, {}, onFetch);

  it("fetches each file the root reaches once, cycles included", async () => {
    const fetched = serve({
      "https://x.test/a": 'import "./b";',
      "https://x.test/b": 'import "./a";',
    });
    const told: string[] = [];
    const root = 'import "https://x.test/a";import "https://x.test/b";';
    expect(await collect(root, (name) => told.push(name))).toEqual({
      main: root,
      "https://x.test/a": 'import "./b";',
      "https://x.test/b": 'import "./a";',
    });
    expect(told).toEqual(["https://x.test/a", "https://x.test/b"]);
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("says which file could not be had", async () => {
    serve({});
    await expect(collect('import "https://x.test/a";')).rejects.toThrow(
      "@lang: 404 Not Found fetching the source (https://x.test/a)",
    );
    await expect(collect('import "ipfs://cid/a";')).rejects.toThrow(
      "@lang: no IPFS resolver available",
    );
  });

  it("asks for an exact version, and gives the latest", async () => {
    serve({
      "https://registry.npmjs.org/lib/latest": '{"version":"3.2.1"}',
    });
    await expect(collect('import "lib/a";')).rejects.toThrow(
      '@lang: import "lib/a" must pin an exact package version, e.g. lib@3.2.1/…',
    );
  });

  it("stops at a graph without an end", async () => {
    let n = 0;
    spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(`import "./${++n}";`)) as unknown as typeof fetch,
    );
    await expect(collect('import "https://x.test/0";')).rejects.toThrow(
      "@lang: import graph exceeds 200 files",
    );
  });
});
