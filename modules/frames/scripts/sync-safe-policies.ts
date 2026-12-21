// Offline regeneration from an upstream checkout. See docs/frames-treasury-executor.md.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const [checkout, compiler] = process.argv.slice(2);
if (!checkout || !compiler)
  throw Error("Expected policy-engine checkout and solc-js package directory");
const solc = createRequire(import.meta.url)(resolve(compiler));
const version = "0.8.30+commit.73712a01.Emscripten.clang";
if (solc.version() !== version) throw Error("Expected solc-js 0.8.30");
const files = [
  "contracts/SafePolicyGuard.sol",
  "contracts/core/PolicyEngine.sol",
  "contracts/interfaces/IERC165.sol",
  "contracts/interfaces/IPolicy.sol",
  "contracts/interfaces/IPolicyEngine.sol",
  "contracts/interfaces/ISafe.sol",
  "contracts/interfaces/ISafeModuleGuard.sol",
  "contracts/interfaces/ISafeTransactionGuard.sol",
  "contracts/interfaces/Operation.sol",
  "contracts/libraries/AccessSelector.sol",
  "contracts/libraries/SignatureExtension.sol",
  "contracts/policies/NativeTransferPolicy.sol",
];
const sources = Object.fromEntries(
  files.map((path) => [
    path,
    { content: readFileSync(join(checkout, path), "utf8") },
  ]),
);
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const sourceHashes = Object.fromEntries(
  files.map((path) => [path, sha256(sources[path].content)]),
);
const checksum = sha256(
  files.map((path) => `${sourceHashes[path]}  ${path}\n`).join(""),
);
if (
  checksum !==
  "55061fdcf295d274c4dd581994c2d9138fdf2442f4a7b981b77531130978f799"
)
  throw Error("Unexpected policy-engine sources");
const dir = new URL("../test/fixtures/", import.meta.url);
const batch = readFileSync(new URL("Safe7579BatchPolicy.sol", dir), "utf8");
sources["Safe7579BatchPolicy.sol"] = { content: batch };
const hook = readFileSync(new URL("Safe7579TestHook.sol", dir), "utf8");
sources["Safe7579TestHook.sol"] = { content: hook };
const settings = {
  evmVersion: "cancun",
  optimizer: { enabled: true, runs: 200 },
  viaIR: true,
};
const output = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: "Solidity",
      sources,
      settings: {
        ...settings,
        outputSelection: { "*": { "*": ["evm.bytecode.object"] } },
      },
    }),
  ),
);
for (const e of output.errors ?? [])
  if (e.severity === "error") throw Error(e.formattedMessage);
const fixture = {
  provenance: {
    repository: "https://github.com/safe-research/policy-engine",
    revision: "cc90e15a6579703923ccd3c3b432863cb4f56d3a",
    license: "LGPL-3.0-only",
    compiler: version,
    settings,
    sourceHashes,
  },
  localBatchSourceHash: sha256(batch),
  localHookSourceHash: sha256(hook),
  hook: `0x${output.contracts["Safe7579TestHook.sol"].Safe7579TestHook.evm.bytecode.object}`,
  batch: `0x${output.contracts["Safe7579BatchPolicy.sol"].Safe7579BatchPolicy.evm.bytecode.object}`,
  control: `0x${output.contracts["Safe7579BatchPolicy.sol"].Safe7579ControlPolicy.evm.bytecode.object}`,
  guard: `0x${output.contracts["contracts/SafePolicyGuard.sol"].SafePolicyGuard.evm.bytecode.object}`,
  native: `0x${output.contracts["contracts/policies/NativeTransferPolicy.sol"].NativeTransferPolicy.evm.bytecode.object}`,
};

writeFileSync(
  new URL("safe-policies.json", dir),
  `${JSON.stringify(fixture, null, 2)}\n`,
);
writeFileSync(
  new URL("safe-policies.LICENSE", dir),
  readFileSync(join(checkout, "LICENSE")),
);
