// Compiles one of the module's contracts with solc-js 0.8.28, resolving
// imports from hegota-support, OpenZeppelin and the reference account.
// Keep the same settings as hegota-support's compileSolidity.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import type { Abi, Hex } from "viem";

const require = createRequire(import.meta.url);

/** The directory of the package `name`, found from one of its files. */
function packageRoot(entry: string, marker: string): string {
  let dir = dirname(require.resolve(entry));
  while (!existsSync(join(dir, marker))) {
    const up = dirname(dir);
    if (up === dir) throw new Error(`cannot find ${marker} above ${entry}`);
    dir = up;
  }
  return dir;
}

const ROOTS: [prefix: string, root: () => string][] = [
  [
    "@forshtat/hegota-support/",
    () =>
      packageRoot(
        "@forshtat/hegota-support/solidity",
        "contracts/HegotaSupport.sol",
      ),
  ],
  [
    "@openzeppelin/contracts/",
    () => dirname(require.resolve("@openzeppelin/contracts/package.json")),
  ],
];

function findImports(path: string): { contents: string } | { error: string } {
  if (
    [
      "FrameAccount8286.sol",
      "FrameContext.sol",
      "interfaces/IERC8286FrameAccount.sol",
      "interfaces/IFrameValidator.sol",
    ].includes(path)
  ) {
    return {
      contents: readFileSync(
        new URL(`../contracts/${path}`, import.meta.url),
        "utf8",
      ),
    };
  }
  for (const [prefix, root] of ROOTS) {
    if (!path.startsWith(prefix)) continue;
    if (path.split(/[\\/]/).includes("..")) break;
    const file = join(root(), path.slice(prefix.length));
    return existsSync(file)
      ? { contents: readFileSync(file, "utf8") }
      : { error: `no such file: ${path}` };
  }
  return {
    error: `cannot import "${path}": only reference contracts, ${ROOTS.map(([p]) => `"${p}…"`).join(" and ")} resolve`,
  };
}

type Reference = { start: number; length: number };

export function compileFrameContract(
  name: string,
  source: string,
): {
  abi: Abi;
  bytecode: Hex;
  deployedBytecode: Hex;
  immutableReferences: Reference[];
} {
  const solc = require("solc");
  const out = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources: { [`${name}.sol`]: { content: source } },
        settings: {
          evmVersion: "cancun",
          optimizer: { enabled: true, runs: 200 },
          outputSelection: {
            "*": {
              "*": [
                "abi",
                "evm.bytecode.object",
                "evm.deployedBytecode.object",
                "evm.deployedBytecode.immutableReferences",
              ],
            },
          },
        },
      }),
      { import: findImports },
    ),
  ) as {
    errors?: { severity: string; formattedMessage: string }[];
    contracts?: Record<
      string,
      Record<
        string,
        {
          abi: Abi;
          evm: {
            bytecode: { object: string };
            deployedBytecode: {
              object: string;
              immutableReferences: Record<string, Reference[]>;
            };
          };
        }
      >
    >;
  };
  const errors = (out.errors ?? []).filter((e) => e.severity === "error");
  if (errors.length > 0)
    throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  const contract = out.contracts?.[`${name}.sol`]?.[basename(name)];
  if (!contract) throw new Error(`${name}.sol defines no contract "${name}"`);
  const { bytecode, deployedBytecode } = contract.evm;
  const references = Object.values(deployedBytecode.immutableReferences);

  return {
    abi: contract.abi,
    bytecode: `0x${bytecode.object}`,
    deployedBytecode: `0x${deployedBytecode.object}`,
    immutableReferences: references.flat(),
  };
}
