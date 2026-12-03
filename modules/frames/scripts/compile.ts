// Compiles one of the module's contracts with the frame-opcode solc
// (scripts/solc.ts), so APPROVE, TXPARAM and SIGDATACOPY are the opcodes
// themselves in the contract's own code. Imports resolve from the
// module's contracts/ and from @openzeppelin/contracts, the only two
// sources it accepts; every source is read here and handed to the
// compiler, which reads no file itself.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import type { Abi, Hex } from "viem";
import { frameSolc } from "./solc";

const require = createRequire(import.meta.url);

const CONTRACTS = join(dirname(fileURLToPath(import.meta.url)), "../contracts");
const OPENZEPPELIN = "@openzeppelin/contracts/";

/** The file behind a source unit name, or why there is none. */
function read(unit: string): string {
  const file = unit.startsWith(OPENZEPPELIN)
    ? join(
        dirname(require.resolve("@openzeppelin/contracts/package.json")),
        unit.slice(OPENZEPPELIN.length),
      )
    : !unit.includes("/")
      ? join(CONTRACTS, unit)
      : undefined;
  if (!file)
    throw new Error(
      `cannot import "${unit}": only "./…" in contracts/ and "${OPENZEPPELIN}…" resolve`,
    );
  if (!existsSync(file)) throw new Error(`no such file: ${unit}`);
  return readFileSync(file, "utf8");
}

const IMPORT = /^\s*import\s+(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']\s*;/gm;

/** `source` and everything it imports, by source unit name. */
function closure(
  unit: string,
  source: string,
  sources: Record<string, { content: string }> = {},
): Record<string, { content: string }> {
  sources[unit] = { content: source };
  for (const [, path] of source.matchAll(IMPORT)) {
    const imported = path!.startsWith(".")
      ? posix.normalize(posix.join(posix.dirname(unit), path!))
      : path!;
    if (imported.startsWith("../"))
      throw new Error(`cannot import "${path}" from ${unit}`);
    if (!(imported in sources)) closure(imported, read(imported), sources);
  }
  return sources;
}

export function compileFrameContract(
  name: string,
  source: string,
): { abi: Abi; bytecode: Hex } {
  const input = JSON.stringify({
    language: "Solidity",
    sources: closure(`${name}.sol`, source),
    settings: {
      evmVersion: "cancun+eip8141",
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  });
  const run = spawnSync(frameSolc(), ["--standard-json"], {
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0)
    throw new Error(`solc failed: ${run.error?.message ?? run.stderr}`);
  const out = JSON.parse(run.stdout) as {
    errors?: { severity: string; formattedMessage: string }[];
    contracts?: Record<
      string,
      Record<string, { abi: Abi; evm: { bytecode: { object: string } } }>
    >;
  };
  const errors = (out.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length > 0)
    throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  const contract = out.contracts?.[`${name}.sol`]?.[name];
  if (!contract) throw new Error(`${name}.sol defines no contract "${name}"`);
  return { abi: contract.abi, bytecode: `0x${contract.evm.bytecode.object}` };
}
