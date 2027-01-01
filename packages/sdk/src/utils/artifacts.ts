/**
 * Session-cached artifact fetching over http(s)/ipfs for module commands
 * that consume circuit artifacts (circom, noir, …). Supports an optional
 * `#sha256=0x…` URL-fragment integrity pin; ipfs:// content is already
 * hash-verified against the CID by the resolver the caller provides.
 */
import { ErrorException } from "../errors";
import type { Report } from "../types";
import type { Phrase, Said } from "./phrase";
import { isCid } from "./verifiedIpfs";

/** How much of a download has arrived; `total` when the server says it. */
export type OnBytes = (done: number, total?: number) => void;

export interface FetchContext {
  /** Where the work says what it is doing: the report of the call. */
  report?: Report;
  /** Follows the download of an artifact (see `downloadProgress`). */
  onBytes?: OnBytes;
  /** Fetch an IPFS cid (or cid/path), hash-verified against the CID. */
  fetchIpfs?: (cidPath: string) => Promise<Uint8Array>;
  /** Prefix for error messages, e.g. `"circom:prove: "`. */
  errorPrefix?: string;
}

// Circuit artifacts are immutable in practice, so cache them for the
// session, keyed by the URL as written. Failures are not cached.
const artifactCache = new Map<string, Promise<Uint8Array>>();

export function fetchArtifact(
  url: string,
  what: string,
  ctx: FetchContext,
): Promise<Uint8Array> {
  let cached = artifactCache.get(url);
  if (!cached) {
    cached = fetchArtifactFresh(url, what, ctx);
    artifactCache.set(url, cached);
    cached.catch(() => artifactCache.delete(url));
  }
  return cached;
}

/** File names every circuit has, which tell none apart. */
const COMMON_NAME =
  /^(artifacts?|build|circuit|final|index|main|output|program|target|wasm|zkey)$/i;

/** What the file of an artifact calls its circuit: "transfer" of
 *  "https://…/transfer.wasm". Undefined when its name says nothing. */
export function artifactName(url: string): string | undefined {
  const [, path] =
    url.replace(/[?#].*$/s, "").match(/^\w+:\/\/[^/]*\/(.*)$/s) ?? [];
  const name = path
    ?.split("/")
    .at(-1)
    ?.replace(/\.[\w.]*$/, "");
  return name &&
    /^[a-z][\w-]{0,39}$/i.test(name) &&
    !COMMON_NAME.test(name) &&
    !isCid(name)
    ? name
    : undefined;
}

const INTEGRITY_RE = /#sha256=(0x[0-9a-fA-F]{64})$/;

async function fetchArtifactFresh(
  urlWithFragment: string,
  what: string,
  ctx: FetchContext,
): Promise<Uint8Array> {
  const prefix = ctx.errorPrefix ?? "";
  // Optional integrity pin: `<url>#sha256=0x…` — the fragment is stripped
  // before fetching and the response digest must match. (ipfs:// content
  // is already hash-verified against the CID.)
  const integrity = urlWithFragment.match(INTEGRITY_RE);
  const url = integrity
    ? urlWithFragment.slice(0, -integrity[0].length)
    : urlWithFragment;
  const bytes = await fetchFile(url, what, ctx);
  if (integrity) {
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as BufferSource),
    );
    const hex = `0x${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    if (hex !== integrity[1].toLowerCase()) {
      throw new ErrorException(
        `${prefix}${what} (${url}) failed its integrity check — expected sha256 ${integrity[1]}, got ${hex}`,
      );
    }
  }
  return bytes;
}

/** The file at an http(s) or ipfs URL, fetched anew. */
export async function fetchFile(
  url: string,
  what: string,
  ctx: FetchContext,
): Promise<Uint8Array> {
  const prefix = ctx.errorPrefix ?? "";
  if (url.startsWith("ipfs://")) {
    if (!ctx.fetchIpfs) {
      throw new ErrorException(
        `${prefix}no IPFS resolver available to fetch ${what} (${url})`,
      );
    }
    try {
      return await ctx.fetchIpfs(url.slice("ipfs://".length));
    } catch (err) {
      throw new ErrorException(
        `${prefix}fetching ${what} (${url}): ${(err as Error).message ?? err}`,
      );
    }
  }
  if (!/^https?:\/\//.test(url)) {
    throw new ErrorException(
      `${prefix}<${what}> must be an http(s):// or ipfs:// URL, got ${url}`,
    );
  }
  try {
    return await download(url, what, ctx.onBytes);
  } catch (err) {
    throw new ErrorException(`${prefix}${(err as Error).message}`);
  }
}

/** Longest a download may go without a byte arriving. How long all of it
 *  takes is not limited: a compiler is megabytes, over any connection. */
const STALL_TIMEOUT = 30_000;

/** The file at an http(s) URL. The error says what was being fetched. */
export async function download(
  url: string,
  what: string,
  onBytes?: OnBytes,
  stallTimeout = STALL_TIMEOUT,
): Promise<Uint8Array> {
  const stall = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(), stallTimeout);
  };
  let res: Response;
  try {
    alive();
    res = await fetch(url, { signal: stall.signal });
    if (res.ok)
      return await readBytes(res, (done, total) => {
        alive();
        onBytes?.(done, total);
      });
  } catch (err) {
    const reason = stall.signal.aborted
      ? `nothing arrived for ${stallTimeout / 1000} s`
      : (err as Error).message;
    throw new Error(`network error fetching ${what} (${url}): ${reason}`);
  } finally {
    clearTimeout(timer);
  }
  void res.body?.cancel().catch(() => {});
  throw new Error(`${res.status} ${res.statusText} fetching ${what} (${url})`);
}

/** The body of `res`, telling `onBytes` how much of it has arrived. */
export async function readBytes(
  res: Response,
  onBytes?: OnBytes,
): Promise<Uint8Array> {
  if (!onBytes || !res.body) return new Uint8Array(await res.arrayBuffer());
  const declared = Number(res.headers.get("content-length")) || undefined;
  const chunks: Uint8Array[] = [];
  let done = 0;
  const tell = () =>
    // The length of a compressed response is that of what travels, and the
    // bytes read are what it unpacks to: past it, it says nothing.
    onBytes(done, declared && done <= declared ? declared : undefined);
  tell();
  const reader = res.body.getReader();
  for (;;) {
    const { value, done: ended } = await reader.read();
    if (ended) break;
    chunks.push(value);
    done += value.length;
    tell();
  }
  const bytes = new Uint8Array(done);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

/**
 * Says `text` while something is downloaded, with how much of it is there.
 * Call the result once per download: several at the same time are added up
 * in the one line, with a total while the size of all of them is known.
 */
export function downloadProgress<T extends string>(
  report: Pick<Report, "busy"> | undefined,
  text: Phrase | Said<T>,
): () => OnBytes {
  report?.busy(text);
  const parts = new Map<object, { done: number; total?: number }>();
  return () => {
    const part = {};
    return (done, total) => {
      parts.set(part, { done, total });
      const all = [...parts.values()];
      const sum = (sizes: number[]) => sizes.reduce((a, b) => a + b, 0);
      const totals = all.flatMap((p) => (p.total ? [p.total] : []));
      report?.busy(text, {
        done: sum(all.map((p) => p.done)),
        total: totals.length === all.length ? sum(totals) : undefined,
        unit: "bytes",
      });
    };
  };
}
