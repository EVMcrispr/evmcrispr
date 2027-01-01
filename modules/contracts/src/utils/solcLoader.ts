import {
  collectSources,
  downloadProgress,
  ErrorException,
  type FetchContext,
  fetchFile,
  fetchSource,
  isSourceUrl,
  phrase,
  type Report,
  type SourceLanguage,
  webLink,
} from "@evmcrispr/sdk";
import type { CompileOptions } from "./solc";
import {
  buildStandardJson,
  compileCacheKey,
  parsePragma,
  pinnedReleases,
  selectContract,
  selectVersion,
  solidityImports,
} from "./solc";
import { SOLC_SHA256 } from "./solcHashes";

// ---------------------------------------------------------------------------
// Network + compiler plumbing for @solidity: release-list fetch, lazy
// soljson download/instantiation (browser + bun via a CJS shim, verified
// against repo-pinned hashes), transitive import prefetching (URL, relative
// and version-pinned npm-style from registry-verified tarballs) and the
// compile cache @solidity and `verify` share.
// ---------------------------------------------------------------------------

const BINARIES_BASE = "https://binaries.soliditylang.org/bin";

export interface CompileResult {
  /** Creation bytecode of the selected contract, 0x-prefixed. */
  bytecode: `0x${string}`;
  /** The exact standard-json input text that was compiled. */
  standardJson: string;
  /** Qualified contract name, e.g. `Token.sol:Token`. */
  qualifiedName: string;
  /** Long compiler version, e.g. `0.8.26+commit.8a97fa7a`. */
  compilerLongVersion: string;
  abi: unknown[];
}

type CompileFn = (inputJson: string) => Promise<string>;

interface ReleaseList {
  /** version → long version, e.g. "0.8.26" → "0.8.26+commit.8a97fa7a" */
  releases: Record<string, string>;
}

let releaseListPromise: Promise<ReleaseList> | undefined;

/** Fetch (once per session, once it is had) the solc release list from
 *  binaries.soliditylang.org. */
export function fetchReleaseList(): Promise<ReleaseList> {
  releaseListPromise ??= (async () => {
    const list = await fetchFile(
      `${BINARIES_BASE}/list.json`,
      "the solc release list",
      SOLIDITY,
    );
    const raw = JSON.parse(new TextDecoder().decode(list)) as {
      releases: Record<string, string>;
    };
    const releases: Record<string, string> = {};
    for (const [version, file] of Object.entries(raw.releases)) {
      // "soljson-v0.8.26+commit.8a97fa7a.js" → "0.8.26+commit.8a97fa7a"
      const m = /^soljson-v((\d+\.\d+\.\d+)\+commit\.[0-9a-f]+)\.js$/.exec(
        file,
      );
      if (m && m[2] === version) releases[version] = m[1];
    }
    if (!Object.keys(releases).length)
      throw new ErrorException("@solidity: invalid solc release list");
    return { releases };
  })();
  // A failure is not kept: the next compile asks again.
  releaseListPromise.catch(() => {
    releaseListPromise = undefined;
  });
  return releaseListPromise;
}

const compilerCache = new Map<string, Promise<CompileFn>>();

/**
 * Instantiate soljson in-process through a CJS shim. Used under Node/bun,
 * where the emscripten wrapper takes its Node path and expects `require`
 * and `__dirname`.
 */
async function instantiateInProcess(src: string): Promise<CompileFn> {
  const mod = { exports: {} as any };
  const { createRequire } = await import(/* @vite-ignore */ "node:module");
  new Function("module", "exports", "require", "__dirname", src)(
    mod,
    mod.exports,
    createRequire(import.meta.url),
    "/",
  );
  const compile = mod.exports.cwrap("solidity_compile", "string", [
    "string",
    "number",
    "number",
  ]) as (input: string, cbPtr: number, ctxPtr: number) => string;
  return async (inputJson) => compile(inputJson, 0, 0);
}

/**
 * Instantiate soljson inside an inline Blob worker. Browsers refuse the
 * synchronous >8 MB WebAssembly compile soljson performs on the main
 * thread, and compiling there would freeze the UI anyway. The worker is
 * kept alive per compiler version (instantiation is the expensive part).
 */
export function instantiateInWorker(
  src: string,
  discard: () => void,
): Promise<CompileFn> {
  const workerSource = `
    let compile = null;
    self.onmessage = (e) => {
      const msg = e.data;
      try {
        if (msg.type === "init") {
          // Indirect eval runs at global scope, so the script's top-level
          // "var Module" becomes a worker global. solc's emscripten build
          // instantiates synchronously (allowed in workers at any size),
          // so Module is ready as soon as eval returns.
          (0, eval)(msg.soljson);
          compile = self.Module.cwrap("solidity_compile", "string", ["string", "number", "number"]);
          self.postMessage({ id: msg.id, ok: true });
        } else {
          self.postMessage({ id: msg.id, ok: true, out: compile(msg.input, 0, 0) });
        }
      } catch (err) {
        self.postMessage({ id: msg.id, ok: false, error: String(err) });
      }
    };`;
  const url = URL.createObjectURL(
    new Blob([workerSource], { type: "text/javascript" }),
  );
  let worker: Worker;
  try {
    worker = new Worker(url);
  } finally {
    URL.revokeObjectURL(url);
  }

  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (out: string | undefined) => void; reject: (e: Error) => void }
  >();
  // A startup failure or a worker crash leaves every outstanding message
  // unanswered. Retire this instance so a later compile can start afresh.
  let failure: ErrorException | undefined;
  const stop = (reason: string) => {
    if (failure) return;
    failure = new ErrorException(
      `@solidity: compiler worker failed: ${reason}`,
    );
    discard();
    worker.terminate();
    for (const request of pending.values()) request.reject(failure);
    pending.clear();
  };
  worker.onerror = (e) => stop(e.message || "could not run the compiler");
  worker.onmessageerror = () => stop("could not read the compiler response");
  worker.onmessage = (e: MessageEvent) => {
    const { id, ok, out, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    if (!ok) return stop(error);
    pending.delete(id);
    p.resolve(out);
  };
  const post = (msg: Record<string, unknown>): Promise<string | undefined> =>
    new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = nextId++;
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ ...msg, id });
      } catch (error) {
        stop(String(error));
      }
    });

  return post({ type: "init", soljson: src }).then(
    () => (inputJson: string) =>
      post({ type: "compile", input: inputJson }) as Promise<string>,
  );
}

/** Download and instantiate a soljson build (memoized per version). */
export function loadCompiler(
  longVersion: string,
  report?: Report,
): Promise<CompileFn> {
  let cached = compilerCache.get(longVersion);
  if (!cached) {
    const discard = () => {
      if (compilerCache.get(longVersion) === cached)
        compilerCache.delete(longVersion);
    };
    cached = (async () => {
      const expected = SOLC_SHA256[longVersion];
      if (!expected) {
        throw new ErrorException(
          `@solidity: solc v${longVersion} has no repo-pinned hash — regenerate it (bun modules/contracts/scripts/generate-solc-hashes.ts) or pin an older release`,
        );
      }
      const download = downloadProgress(
        report,
        phrase("Downloading solc $version", {
          version: longVersion.split("+")[0],
        }),
      );
      const bytes = await fetchFile(
        `${BINARIES_BASE}/soljson-v${longVersion}.js`,
        `solc v${longVersion}`,
        { errorPrefix: SOLIDITY.errorPrefix, onBytes: download() },
      );
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer),
      );
      const hex = `0x${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
      if (hex !== expected) {
        throw new ErrorException(
          `@solidity: the downloaded solc v${longVersion} does not match its pinned hash (got ${hex}, expected ${expected})`,
        );
      }
      const src = new TextDecoder().decode(bytes);

      const isNode = typeof process !== "undefined" && !!process.versions?.node;
      const compile = isNode
        ? await instantiateInProcess(src)
        : await instantiateInWorker(src, discard);
      return compile;
    })();
    compilerCache.set(longVersion, cached);
    cached.catch(discard);
  }
  return cached;
}

const SOLIDITY: SourceLanguage<typeof solidityImports> = {
  errorPrefix: "@solidity: ",
  link: "import",
  statement: solidityImports,
  inlineHint:
    "flatten the contract, host it at a URL, or use version-pinned npm imports (@scope/pkg@x.y.z/File.sol)",
  examplePackage: "@scope/pkg",
};

/** Source unit name used for inline (non-URL) root sources. */
export const INLINE_ROOT_NAME = "input.sol";

interface SolcError {
  severity: string;
  formattedMessage?: string;
  message: string;
}

async function compileFresh(
  sourceArg: string,
  opts: CompileOptions,
  ctx: FetchContext,
): Promise<CompileResult> {
  // 1. Root source: URL vs inline.
  let rootSource: string;
  let rootName: string;
  if (isSourceUrl(sourceArg)) {
    rootName = sourceArg;
    rootSource = await fetchSource(sourceArg, {
      ...ctx,
      errorPrefix: SOLIDITY.errorPrefix,
    });
  } else {
    rootName = INLINE_ROOT_NAME;
    rootSource = sourceArg;
  }

  // 2. Import closure.
  const sources = await collectSources(
    { name: rootName, source: rootSource },
    SOLIDITY,
    ctx,
    (name) =>
      ctx.report?.busy(phrase("Fetching $name", { name: webLink(name) })),
  );

  // 3. Compiler version.
  const { releases } = await fetchReleaseList();
  let version: string;
  if (opts.version) {
    if (!releases[opts.version]) {
      throw new ErrorException(
        `@solidity: unknown solc release "${opts.version}"`,
      );
    }
    version = opts.version;
  } else {
    const pragma = parsePragma(rootSource);
    if (!pragma) {
      throw new ErrorException(
        "@solidity: no `pragma solidity` found — pin a compiler with version:<x.y.z>",
      );
    }
    version = selectVersion(pragma, pinnedReleases(releases, SOLC_SHA256));
  }
  const longVersion = releases[version];

  // 4. Compile.
  const standardJson = buildStandardJson(sources, opts);
  const compile = await loadCompiler(longVersion, ctx.report);
  ctx.report?.busy(phrase("Compiling with solc $version", { version }));
  const output = JSON.parse(await compile(standardJson)) as {
    errors?: SolcError[];
    contracts?: Record<string, Record<string, any>>;
  };

  const errors = (output.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length) {
    const detail = errors
      .slice(0, 5)
      .map((e) => e.formattedMessage ?? e.message)
      .join("\n")
      .trim();
    throw new ErrorException(`@solidity: compilation failed:\n${detail}`);
  }

  // 5. Target contract.
  const selected = selectContract(
    output.contracts ?? {},
    rootName,
    opts.contract,
  );

  return {
    bytecode: selected.bytecode,
    standardJson,
    qualifiedName: selected.qualifiedName,
    compilerLongVersion: longVersion,
    abi: selected.abi,
  };
}

/**
 * Compile a source (inline text or URL) with the given options, memoized
 * per (source, options) so the @solidity companions reuse one compile
 * across a deploy + verify script.
 */
export function compileCached(
  sourceArg: string,
  opts: CompileOptions,
  ctx: FetchContext,
  compileCache = new Map<string, Promise<CompileResult>>(),
): Promise<CompileResult> {
  const key = compileCacheKey(sourceArg, opts);
  let cached = compileCache.get(key);
  if (!cached) {
    cached = compileFresh(sourceArg, opts, ctx);
    compileCache.set(key, cached);
    cached.catch(() => compileCache.delete(key));
  }
  return cached;
}
