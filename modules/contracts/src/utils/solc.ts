import { ErrorException, Num } from "@evmcrispr/sdk";
import { keccak256, toHex } from "viem";

// ---------------------------------------------------------------------------
// Pure helpers for the @solidity compile pipeline: option parsing, pragma
// version selection, standard-json construction and target-contract
// selection. Everything network-bound lives in solcLoader.ts.
// ---------------------------------------------------------------------------

/** Oldest release the vendored wrapper supports: `solidity_compile` with the
 *  (input, callbackPtr, contextPtr) signature is stable from 0.6.0 on. */
export const MIN_SOLC_VERSION = "0.6.0";

export interface CompileOptions {
  /** Explicit compiler release, e.g. "0.8.26". Overrides pragma detection. */
  version?: string;
  optimizerEnabled: boolean;
  optimizerRuns: number;
  viaIR: boolean;
  evmVersion?: string;
  /** Target contract name when the source defines several. */
  contract?: string;
  /** Deployed library addresses by name, linked at compile time. */
  libraries?: Record<string, string>;
}

export const DEFAULT_OPTIONS: CompileOptions = {
  optimizerEnabled: true,
  optimizerRuns: 200,
  viaIR: false,
};

const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** Named-arg values @solidity accepts (post-binding). */
export interface SolidityOptionArgs {
  version?: unknown;
  runs?: unknown;
  optimizer?: unknown;
  "via-ir"?: unknown;
  evm?: unknown;
  contract?: unknown;
  libraries?: unknown;
}

/**
 * Build a normalized option set from @solidity's named args:
 * `version:0.8.26`, `runs:1000`, `optimizer:false`, `via-ir:true`,
 * `evm:cancun`, `contract:MyToken`. Unknown names are rejected by the
 * named-arg binder itself.
 */
export function buildCompileOptions(args: SolidityOptionArgs): CompileOptions {
  const opts: CompileOptions = { ...DEFAULT_OPTIONS };
  if (args.version !== undefined) {
    const version = String(args.version);
    if (!VERSION_RE.test(version)) {
      throw new ErrorException(
        `@solidity: invalid version "${version}" — expected e.g. version:0.8.26`,
      );
    }
    opts.version = version;
  }
  if (args.runs !== undefined) {
    const runs = optimizerRuns(args.runs);
    if (runs === undefined) {
      throw new ErrorException(
        `@solidity: invalid runs "${String(args.runs)}" — expected e.g. runs:1000`,
      );
    }
    opts.optimizerEnabled = true;
    opts.optimizerRuns = runs;
  }
  if (args.optimizer !== undefined) {
    opts.optimizerEnabled = args.optimizer === true;
  }
  if (args["via-ir"] !== undefined) {
    opts.viaIR = args["via-ir"] === true;
  }
  if (args.evm !== undefined) {
    opts.evmVersion = String(args.evm);
  }
  if (args.contract !== undefined) {
    opts.contract = String(args.contract);
  }
  if (args.libraries !== undefined) {
    opts.libraries = buildLibraries(args.libraries);
  }
  return opts;
}

export function optimizerRuns(value: unknown): number | undefined {
  try {
    const exact = Num(value);
    if (!exact.isInteger()) return;
    const runs = exact.toNumber();
    return Number.isSafeInteger(runs) && runs >= 0 ? runs : undefined;
  } catch {
    return;
  }
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Parse a `libraries:` value — an entries array like
 * `[[TranscriptLib $translib] [RelationsLib $rellib]]` — into a
 * name → address map for solc's `settings.libraries` (contracts whose
 * libraries have external functions need them deployed and linked).
 */
export function buildLibraries(value: unknown): Record<string, string> {
  if (!Array.isArray(value)) {
    throw new ErrorException(
      "@solidity: libraries must be an entries array like libraries:[[LibName 0x…]]",
    );
  }
  const libraries: Record<string, string> = Object.create(null);
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new ErrorException(
        `@solidity: libraries entries must be [name address] pairs, got ${JSON.stringify(entry)}`,
      );
    }
    const name = String(entry[0]);
    const address = String(entry[1]);
    if (!ADDRESS_RE.test(address)) {
      throw new ErrorException(
        `@solidity: library "${name}" has an invalid address: ${address}`,
      );
    }
    if (libraries[name] !== undefined) {
      throw new ErrorException(`@solidity: duplicate library "${name}"`);
    }
    libraries[name] = address;
  }
  return libraries;
}

// A string can itself contain a comment opener, including the // of a URL.
// Match both together so only tokens outside them can start directives.
const NON_CODE =
  /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/g;
const IMPORT_TOKENS = new RegExp(`${NON_CODE.source}|\\bimport\\b|;`, "g");

export function* solidityImports(source: string): Iterable<string> {
  let reading = false;
  for (const [token] of source.matchAll(IMPORT_TOKENS)) {
    if (token === "import") reading = true;
    else if (token === ";") reading = false;
    else if (reading && token[0] !== "/") {
      yield token.slice(1, -1);
      reading = false;
    }
  }
}

/** Every version directive in the root file constrains the compiler. */
export function parsePragma(source: string): string | undefined {
  const code = source.replace(NON_CODE, " ");
  const directives = code.matchAll(/\bpragma\s+solidity\s+([^;]+);/g);
  return Array.from(directives, (m) => m[1].trim()).join(" ") || undefined;
}

type Semver = [number, number, number];

function parseSemver(v: string): Semver | undefined {
  const m = v.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function cmp(a: Semver, b: Semver): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

interface Comparator {
  op: "=" | "^" | ">" | ">=" | "<" | "<=";
  v: Semver;
}

function parseConstraint(constraint: string): Comparator[] {
  const parts = constraint
    .replace(/(\^|>=|<=|>|<|=)\s*/g, " $1")
    .split(/\s+/)
    .filter(Boolean);
  const comparators: Comparator[] = [];
  for (const part of parts) {
    const m = part.match(/^(\^|>=|<=|>|<|=)?\s*v?(\d+\.\d+\.\d+)$/);
    if (!m) {
      throw new ErrorException(
        `@solidity: unsupported pragma/version constraint "${constraint}" — pin one with version:<x.y.z>`,
      );
    }
    const v = parseSemver(m[2]);
    if (!v) {
      throw new ErrorException(
        `@solidity: unsupported version "${part}" in constraint "${constraint}"`,
      );
    }
    comparators.push({ op: (m[1] as Comparator["op"]) ?? "=", v });
  }
  return comparators;
}

function satisfies(v: Semver, c: Comparator): boolean {
  const d = cmp(v, c.v);
  switch (c.op) {
    case "=":
      return d === 0;
    case ">":
      return d > 0;
    case ">=":
      return d >= 0;
    case "<":
      return d < 0;
    case "<=":
      return d <= 0;
    case "^": {
      if (d < 0) return false;
      // ^0.y.z pins the minor; ^x.y.z (x>0) pins the major.
      if (c.v[0] === 0) return v[0] === 0 && v[1] === c.v[1];
      return v[0] === c.v[0];
    }
  }
}

/**
 * Pick the newest release from `releases` (list.json `releases` keys, e.g.
 * "0.8.26") satisfying `constraint` (a pragma expression or an exact pin).
 * Releases older than MIN_SOLC_VERSION are never selected.
 */
/** The releases whose build has a hash pinned in the repo: one published
 *  since the hashes were last generated cannot be verified, so a version
 *  range never picks it. */
export function pinnedReleases(
  releases: Record<string, string>,
  pinned: Record<string, string>,
): string[] {
  return Object.keys(releases).filter((version) => pinned[releases[version]]);
}

export function selectVersion(constraint: string, releases: string[]): string {
  const comparators = parseConstraint(constraint);
  const min = parseSemver(MIN_SOLC_VERSION) as Semver;
  const candidates = releases
    .map((r) => ({ r, v: parseSemver(r) }))
    .filter((x): x is { r: string; v: Semver } => x.v !== undefined)
    .filter((x) => cmp(x.v, min) >= 0)
    .filter((x) => comparators.every((c) => satisfies(x.v, c)))
    .sort((a, b) => cmp(b.v, a.v));
  if (!candidates.length) {
    throw new ErrorException(
      `@solidity: no solc release ≥ ${MIN_SOLC_VERSION} satisfies "${constraint}"`,
    );
  }
  return candidates[0].r;
}

/** The explorer may only give a bare contract name. Match declarations,
 * ignoring comments and quoted literals, even between the keyword and name. */
export function declaringFiles(
  sources: Record<string, { content?: string }>,
  name: string,
): string[] {
  const matches: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    if (typeof source?.content !== "string") continue;
    const code = source.content.replace(NON_CODE, " ");
    for (const declaration of code.matchAll(
      /\b(?:contract|library|interface)\s+([\w$]+)/g,
    )) {
      if (declaration[1] !== name) continue;
      matches.push(file);
      break;
    }
  }
  return matches;
}

/** Build the solc standard-json input for a set of prefetched sources. */
export function buildStandardJson(
  sources: Record<string, string>,
  opts: CompileOptions,
): string {
  const settings: Record<string, unknown> = {
    optimizer: { enabled: opts.optimizerEnabled, runs: opts.optimizerRuns },
    outputSelection: { "*": { "*": ["evm.bytecode.object", "abi"] } },
  };
  if (opts.viaIR) settings.viaIR = true;
  if (opts.evmVersion) settings.evmVersion = opts.evmVersion;
  if (opts.libraries && Object.keys(opts.libraries).length) {
    // Unqualified: offer the address map to every source unit — solc only
    // links the names each unit actually references.
    settings.libraries = Object.fromEntries(
      Object.keys(sources).map((name) => [name, opts.libraries]),
    );
  }
  return JSON.stringify({
    language: "Solidity",
    sources: Object.fromEntries(
      Object.entries(sources).map(([name, content]) => [name, { content }]),
    ),
    settings,
  });
}

export interface SelectedContract {
  /** Qualified name, e.g. `Token.sol:Token`. */
  qualifiedName: string;
  /** Creation bytecode, 0x-prefixed. */
  bytecode: `0x${string}`;
  abi: unknown[];
}

interface SolcContractOutput {
  abi: unknown[];
  evm?: { bytecode?: { object?: string } };
}

/**
 * Pick the target contract from solc output. Preference order:
 * explicit `contract:` option → single deployable contract in the root
 * source unit → root file-stem match → single deployable contract overall.
 */
export function selectContract(
  contracts: Record<string, Record<string, SolcContractOutput>>,
  rootSourceName: string,
  contractHint: string | undefined,
): SelectedContract {
  interface Candidate {
    file: string;
    name: string;
    out: SolcContractOutput;
  }
  const all: Candidate[] = [];
  for (const [file, byName] of Object.entries(contracts ?? {})) {
    for (const [name, out] of Object.entries(byName)) {
      all.push({ file, name, out });
    }
  }

  const deployable = all.filter(
    (c) => (c.out.evm?.bytecode?.object ?? "") !== "",
  );

  let picked: Candidate | undefined;
  if (contractHint) {
    const matches = all.filter((c) => c.name === contractHint);
    if (!matches.length) {
      throw new ErrorException(
        `@solidity: contract "${contractHint}" not found — defined contracts: ${all.map((c) => c.name).join(", ") || "none"}`,
      );
    }
    if (matches.length > 1) {
      throw new ErrorException(
        `@solidity: contract "${contractHint}" is defined in several files: ${matches.map((c) => c.file).join(", ")}`,
      );
    }
    picked = matches[0];
    if ((picked.out.evm?.bytecode?.object ?? "") === "") {
      throw new ErrorException(
        `@solidity: contract "${contractHint}" has no deployable bytecode (abstract contract or interface)`,
      );
    }
  } else {
    const inRoot = deployable.filter((c) => c.file === rootSourceName);
    if (inRoot.length === 1) {
      picked = inRoot[0];
    } else {
      const stem = rootSourceName
        .split("/")
        .pop()
        ?.replace(/\.sol$/, "");
      const pool = inRoot.length ? inRoot : deployable;
      const stemMatch = pool.filter((c) => c.name === stem);
      if (stemMatch.length === 1) {
        picked = stemMatch[0];
      } else if (deployable.length === 1) {
        picked = deployable[0];
      }
    }
  }

  if (!picked) {
    const names = deployable.map((c) => c.name);
    throw new ErrorException(
      names.length
        ? `@solidity: several deployable contracts found (${names.join(", ")}) — pick one with contract:<Name>`
        : "@solidity: no deployable contract found in the source",
    );
  }

  const bytecode = picked.out.evm!.bytecode!.object!;
  if (bytecode.includes("__"))
    throw new ErrorException(
      `@solidity: ${picked.name} needs external libraries — link their addresses with libraries:[[LibName 0x…]]`,
    );
  return {
    qualifiedName: `${picked.file}:${picked.name}`,
    bytecode: `0x${bytecode}`,
    abi: picked.out.abi ?? [],
  };
}

/** Stable cache key for a (source, options) compile request. */
export function compileCacheKey(source: string, opts: CompileOptions): string {
  const normalized = JSON.stringify({
    version: opts.version ?? null,
    optimizerEnabled: opts.optimizerEnabled,
    optimizerRuns: opts.optimizerRuns,
    viaIR: opts.viaIR,
    evmVersion: opts.evmVersion ?? null,
    contract: opts.contract ?? null,
    libraries: opts.libraries ?? null,
  });
  return keccak256(toHex(`${source}\0${normalized}`));
}
