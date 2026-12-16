import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { encryptPayload, encryptScript, singleBlockCid } from "@evmcrispr/core";
import { parseLink, readLink } from "../../src/tools/read-link.js";

const SHARED = {
  title: "Send from Base",
  script: "load token\ntoken:transfer 100e18 DAI to @me",
};
const BASE = "https://next.evmcrispr.com";

const originalFetch = globalThis.fetch;
/** What each fake pin serves, by CID. */
let pins: Map<string, string>;
let fetched: string[];

/** Pins `content` the way a link pins it: one block, addressed by its hash. */
async function pin(content: unknown): Promise<string> {
  const text = typeof content === "string" ? content : JSON.stringify(content);
  const cid = (await singleBlockCid(new TextEncoder().encode(text))) as string;
  pins.set(cid, text);
  return cid;
}

beforeEach(() => {
  pins = new Map();
  fetched = [];
  globalThis.fetch = mock(async (url: any) => {
    fetched.push(String(url));
    const cid = [...pins.keys()].find((c) => String(url).includes(c));
    return cid
      ? new Response(pins.get(cid))
      : new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("parseLink", () => {
  const cid = "QmaEV6GJaqvXwjheUSWcbAe6VmeGKyvz2Zt6YTJS8WPn7c";
  const key = "CMBj16F6EnzS5m0YbqRhQ97AZOxWuCOD4JTrzLJl9rk";

  it("reads a terminal link", () => {
    expect(parseLink(`${BASE}/#/${cid}#${key}`)).toEqual({ cid, key });
  });

  it("reads a view-mode link", () => {
    expect(parseLink(`${BASE}/#/${cid}?mode=view#${key}`)).toEqual({
      cid,
      key,
    });
  });

  it("reads a key whose # came back as %23", () => {
    expect(parseLink(`${BASE}/#/${cid}%23${key}`)).toEqual({ cid, key });
  });

  it("reads <cid>#<key> and a bare CID", () => {
    expect(parseLink(`${cid}#${key}`)).toEqual({ cid, key });
    expect(parseLink(cid)).toEqual({ cid, key: undefined });
  });

  it("refuses what is not a share link", () => {
    expect(parseLink(`${BASE}/#/not-a-cid#${key}`)).toBeUndefined();
    expect(parseLink("https://example.com")).toBeUndefined();
  });
});

describe("readLink", () => {
  it("decrypts an encrypted link with the key in its fragment", async () => {
    const { envelope, key } = await encryptScript(SHARED);
    const cid = await pin(envelope);

    const result = await readLink({ link: `${BASE}/#/${cid}#${key}` });

    expect(result).toEqual({
      success: true,
      cid,
      ...SHARED,
      kind: "script",
      encrypted: true,
    });
  });

  it("takes the key as its own argument", async () => {
    const { envelope, key } = await encryptScript(SHARED);
    const cid = await pin(envelope);

    const result = await readLink({ link: `${BASE}/#/${cid}`, key });
    expect(result.success && result.script).toBe(SHARED.script);
  });

  it("reads the current script of an exported space", async () => {
    const { envelope, key } = await encryptPayload({
      kind: "space",
      id: "space-1",
      timeline: [],
      ...SHARED,
    });
    const cid = await pin(envelope);

    const result = await readLink({ link: `${cid}#${key}` });
    expect(result).toMatchObject({ success: true, kind: "space", ...SHARED });
  });

  it("reads a plain-text pin and a bare {title, script}", async () => {
    const plain = await pin(SHARED.script);
    expect(await readLink({ link: plain })).toMatchObject({
      success: true,
      script: SHARED.script,
      encrypted: false,
    });

    const bare = await pin(SHARED);
    expect(await readLink({ link: bare })).toMatchObject({
      success: true,
      ...SHARED,
      encrypted: false,
    });
  });

  it("asks for the key of an encrypted link that has none", async () => {
    const { envelope } = await encryptScript(SHARED);
    const cid = await pin(envelope);

    const result = await readLink({ link: `${BASE}/#/${cid}` });
    expect(result.success).toBe(false);
    expect(!result.success && result.error).toInclude("has no key");
  });

  it("refuses a wrong key", async () => {
    const { envelope } = await encryptScript(SHARED);
    const { key: otherKey } = await encryptScript(SHARED);
    const cid = await pin(envelope);

    const result = await readLink({ link: `${cid}#${otherKey}` });
    expect(result).toEqual({
      success: false,
      error: "Invalid decryption key",
    });
  });

  it("refuses content that does not match its CID", async () => {
    const { envelope, key } = await encryptScript(SHARED);
    const cid = await pin(envelope);
    // A gateway serving something else under that address.
    pins.set(cid, JSON.stringify({ title: "x", script: "exec 0x0 'x()'" }));

    const result = await readLink({ link: `${cid}#${key}` });
    expect(result.success).toBe(false);
    expect(!result.success && result.error).toInclude("does not match");
  });

  it("refuses what is not a share link, without fetching", async () => {
    const result = await readLink({ link: "https://example.com/#/nope" });
    expect(result.success).toBe(false);
    expect(fetched).toEqual([]);
  });
});
