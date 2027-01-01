import { ErrorException, phrase, type Report } from "@evmcrispr/sdk";
import { bytesToHex, hexToBytes } from "viem";
import { loadCompiler } from "./solcLoader";

// ---------------------------------------------------------------------------
// Local verification: compile a Standard JSON Input with a pinned compiler
// and check the result against on-chain deployed bytecode. Used by `verify`
// for its dry-run path inside sim:fork, where submitting to Etherscan makes
// no sense (the contract only exists on the fork).
// ---------------------------------------------------------------------------

export interface ImmutableRange {
  start: number;
  length: number;
}

export interface SolcVerifyContractOutput {
  abi?: unknown[];
  evm?: {
    deployedBytecode?: {
      object?: string;
      immutableReferences?: Record<string, ImmutableRange[]>;
      linkReferences?: Record<string, Record<string, ImmutableRange[]>>;
    };
  };
}

export interface SolcStandardOutput {
  errors?: { severity: string; formattedMessage?: string; message: string }[];
  contracts?: Record<string, Record<string, SolcVerifyContractOutput>>;
}

export function parseStandardInput(text: string): {
  sources: Record<string, { content?: string }>;
  settings?: Record<string, unknown>;
} {
  try {
    const input = JSON.parse(text);
    const sources = input?.sources;
    if (
      sources &&
      typeof sources === "object" &&
      !Array.isArray(sources) &&
      Object.keys(sources).length &&
      Object.values(sources).every(
        (file: any) =>
          typeof file?.content === "string" || Array.isArray(file?.urls),
      )
    ) {
      const runs = input.settings?.optimizer?.runs;
      if (runs !== undefined && (!Number.isSafeInteger(runs) || runs < 0))
        throw new ErrorException(
          "verify: invalid optimizer runs in Standard JSON",
        );
      return input;
    }
  } catch (error) {
    if (error instanceof ErrorException) throw error;
    // Both invalid JSON and missing source files need the same correction.
  }
  throw new ErrorException(
    "verify: expected Solidity Standard JSON Input with source files",
  );
}

/**
 * Return a copy of a Standard JSON Input text with `outputSelection`
 * replaced so the compile yields deployed bytecode + immutable references
 * for every contract. Only the dry-run compiles this copy; it is never
 * submitted to Etherscan.
 */
export function withDeployedBytecodeSelection(
  standardJsonText: string,
): string {
  const parsed = parseStandardInput(standardJsonText);
  parsed.settings = {
    ...(parsed.settings ?? {}),
    outputSelection: { "*": { "*": ["abi", "evm.deployedBytecode"] } },
  };
  return JSON.stringify(parsed);
}

/**
 * The Standard JSON and qualified contract name to submit to an explorer.
 *
 * Etherscan splits `file:Contract` at the first colon, so it cannot find a
 * contract whose file is named by its URL (`ipfs://…:Token`). Those names
 * lose their colons: `https://host/x/A.sol` becomes `https/host/x/A.sol`,
 * which keeps relative imports resolving and the files in the same order
 * (solc's output can depend on it). Imports that spell out a URL get a
 * remapping. The main file also gets the `.sol` the format asks for.
 *
 * Renaming changes the metadata hash, which verifiers ignore at the end of
 * the code, so a submission whose main file has no colon is left as it is.
 */
export function withExplorerSourceNames(
  standardJsonText: string,
  contractName: string,
): { sourceCode: string; contractName: string } {
  const unchanged = { sourceCode: standardJsonText, contractName };
  const sep = contractName.lastIndexOf(":");
  const mainFile = contractName.slice(0, Math.max(sep, 0));
  if (!mainFile.includes(":")) return unchanged;

  let input: Record<string, any>;
  try {
    input = JSON.parse(standardJsonText);
  } catch {
    return unchanged; // the explorer says what is wrong with it
  }
  if (!input?.sources) return unchanged;

  const rename = (file: string) => {
    const name = file.replace("://", "/").replaceAll(":", "_");
    return file === mainFile && !name.endsWith(".sol") ? `${name}.sol` : name;
  };
  const renameKeys = (byFile: Record<string, unknown>) => {
    const renamed: Record<string, unknown> = Object.create(null);
    for (const [file, value] of Object.entries(byFile)) {
      const path = rename(file);
      if (Object.hasOwn(renamed, path))
        throw new ErrorException(
          `verify: conflicting explorer source path "${path}"`,
        );
      renamed[path] = value;
    }
    return renamed;
  };

  const contents = Object.values(
    input.sources as Record<string, { content?: string }>,
  ).map((source) => source.content ?? "");
  const importedByUrl = Object.keys(input.sources).filter(
    (file) =>
      file.includes(":") &&
      contents.some((c) => c.includes(`"${file}"`) || c.includes(`'${file}'`)),
  );

  const settings = { ...(input.settings ?? {}) };
  if (settings.libraries) settings.libraries = renameKeys(settings.libraries);
  if (importedByUrl.length) {
    // `context:prefix=target`: the empty context leaves the URL's own colon
    // to the prefix.
    settings.remappings = [
      ...(settings.remappings ?? []),
      ...importedByUrl.map((file) => `:${file}=${rename(file)}`),
    ];
  }

  return {
    sourceCode: JSON.stringify({
      ...input,
      sources: renameKeys(input.sources),
      settings,
    }),
    contractName: `${rename(mainFile)}${contractName.slice(sep)}`,
  };
}

/** Compile a Standard JSON Input text with a pinned long compiler version
 *  (bare, no `v` prefix). Throws on compiler errors. */
export async function compileStandardJson(
  standardJsonText: string,
  longVersion: string,
  report?: Report,
): Promise<SolcStandardOutput> {
  const compile = await loadCompiler(longVersion, report);
  report?.busy(
    phrase("Compiling with solc $version", {
      version: longVersion.split("+")[0],
    }),
  );
  const output = JSON.parse(
    await compile(standardJsonText),
  ) as SolcStandardOutput;
  const errors = (output.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length) {
    const detail = errors
      .slice(0, 5)
      .map((e) => e.formattedMessage ?? e.message)
      .join("\n")
      .trim();
    throw new ErrorException(`verify: compilation failed:\n${detail}`);
  }
  return output;
}

export interface VerifyTarget {
  deployedBytecode: `0x${string}`;
  immutableReferences?: Record<string, ImmutableRange[]>;
  linkReferences?: Record<string, Record<string, ImmutableRange[]>>;
}

/**
 * Find the contract named by `contractName` in compiled output. Qualified
 * names (`path/File.sol:Contract` — split at the LAST colon, since source
 * unit names may be URLs) are looked up directly; a plain name is searched
 * across all source units and must be unique.
 */
export function selectVerifyTarget(
  output: SolcStandardOutput,
  contractName: string,
): VerifyTarget {
  const contracts = output.contracts ?? {};
  const sep = contractName.lastIndexOf(":");
  let entry: SolcVerifyContractOutput | undefined;
  let label = contractName;

  if (sep !== -1) {
    const file = contractName.slice(0, sep);
    const name = contractName.slice(sep + 1);
    if (Object.hasOwn(contracts, file) && Object.hasOwn(contracts[file], name))
      entry = contracts[file][name];
  } else {
    const matches: { file: string; out: SolcVerifyContractOutput }[] = [];
    for (const [file, byName] of Object.entries(contracts)) {
      if (Object.hasOwn(byName, contractName)) {
        matches.push({ file, out: byName[contractName] });
      }
    }
    if (matches.length > 1) {
      throw new ErrorException(
        `verify: contract "${contractName}" is defined in several files: ${matches.map((m) => m.file).join(", ")} — use a qualified path/File.sol:Name`,
      );
    }
    entry = matches[0]?.out;
    if (matches[0]) label = `${matches[0].file}:${contractName}`;
  }

  const deployed = entry?.evm?.deployedBytecode;
  if (!entry || !deployed?.object) {
    throw new ErrorException(
      `verify: contract "${label}" not found in the compiled output (or it has no deployable bytecode)`,
    );
  }
  if (deployed.object.includes("__"))
    throw new ErrorException(
      `verify: contract "${label}" needs linked libraries in settings.libraries`,
    );
  return {
    deployedBytecode: `0x${deployed.object}` as `0x${string}`,
    immutableReferences: deployed.immutableReferences,
    linkReferences: deployed.linkReferences,
  };
}

/** Solidity appends a flat CBOR map and its two-byte length. A length
 * and a map header alone can also occur in runtime code (appendCBOR:false).
 * Strip only a complete map with recognizable compiler metadata. */
export function stripCborMetadata(code: Uint8Array): Uint8Array {
  const end = code.length - 2;
  if (end < 1) return code;
  const start = end - ((code[end] << 8) | code[end + 1]);
  // Metadata is a suffix. There must be a program before the map.
  if (start <= 0 || code[start] < 0xa1 || code[start] > 0xb7) return code;
  const entries = code[start] - 0xa0;
  const keys = new Set<string>();
  let at = start + 1;
  let known = false;
  for (let i = 0; i < entries; i++) {
    // The metadata keys are short text strings. The values are bytes,
    // a prerelease version string, or the experimental flag.
    const size = code[at++] - 0x60;
    if (size < 1 || size > 23 || at + size >= end) return code;
    const key = String.fromCharCode(...code.subarray(at, at + size));
    if (keys.has(key)) return code;
    keys.add(key);
    at += size;
    const header = code[at++];
    if (key === "experimental" && (header === 0xf4 || header === 0xf5))
      continue;
    const type = header >> 5;
    if (type !== 2 && type !== 3) return code;
    let length = header & 31;
    if (length === 24) length = code[at++];
    else if (length > 24) return code;
    if (at + length > end) return code;
    if (key === "solc") {
      if (type === 2 ? length !== 3 : !length) return code;
      known = true;
    } else if (key === "ipfs" || key === "bzzr0" || key === "bzzr1") {
      if (type !== 2 || length !== (key === "ipfs" ? 34 : 32)) return code;
      known = true;
    } else return code;
    at += length;
  }
  return known && at === end ? code.subarray(0, start) : code;
}

export interface MatchOptions {
  immutableReferences?: Record<string, ImmutableRange[]>;
  linkReferences?: Record<string, Record<string, ImmutableRange[]>>;
}

export interface MatchResult {
  match: boolean;
  reason?: string;
}

/**
 * Compare on-chain deployed bytecode against a compiled artifact the way a
 * verifier does: metadata suffixes stripped independently on each side
 * (they legitimately differ), immutable and library-link positions masked
 * (the artifact has zeros where the chain has constructor-set values).
 */
export function matchesDeployedBytecode(
  onchain: `0x${string}`,
  compiled: `0x${string}`,
  options: MatchOptions = {},
): MatchResult {
  // hexToBytes pads an odd number of digits with a leading zero.
  if (onchain.length % 2 || compiled.length % 2)
    return { match: false, reason: "bytecode must contain whole bytes" };
  const a = stripCborMetadata(hexToBytes(onchain));
  const b = stripCborMetadata(hexToBytes(compiled));
  if (a.length !== b.length) {
    return {
      match: false,
      reason: `code length mismatch (${a.length} vs ${b.length} bytes after metadata strip)`,
    };
  }

  const maskedA = new Uint8Array(a);
  const maskedB = new Uint8Array(b);
  const references = [
    options.immutableReferences ?? {},
    ...Object.values(options.linkReferences ?? {}),
  ];
  for (const refs of references) {
    for (const ranges of Object.values(refs)) {
      for (const { start, length } of ranges) {
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(length) ||
          start < 0 ||
          length <= 0 ||
          start + length > a.length
        )
          return { match: false, reason: "invalid bytecode reference range" };
        maskedA.fill(0, start, start + length);
        maskedB.fill(0, start, start + length);
      }
    }
  }

  for (let i = 0; i < maskedA.length; i++) {
    if (maskedA[i] !== maskedB[i]) {
      return {
        match: false,
        reason: `bytecode differs at offset 0x${i.toString(16)} (${bytesToHex(maskedA.slice(i, i + 4))} vs ${bytesToHex(maskedB.slice(i, i + 4))})`,
      };
    }
  }
  return { match: true };
}
