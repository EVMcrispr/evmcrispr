/** Build upstream releases first; this script pins only artifacts used by local tests. */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const sources = [
  {
    name: "kernel",
    root: process.env.KERNEL_FIXTURE_ROOT,
    revision: "03f7f5cf5871cda0070e4223f196f5b577f6cde2",
    repository: "https://github.com/zerodevapp/kernel",
    compiler: "0.8.36",
    optimizerRuns: 200,
    contracts: ["Kernel", "KernelFactory", "ECDSAValidator"],
  },
  {
    name: "nexus",
    root: process.env.NEXUS_FIXTURE_ROOT,
    revision: "8db1a6e41780dd0cc85298b0cbe6ab493adc6bb5",
    repository: "https://github.com/bcnmy/nexus",
    compiler: "0.8.27",
    optimizerRuns: 777,
    contracts: [
      "Nexus",
      "NexusAccountFactory",
      "NexusBootstrap",
      "K1Validator",
      "EntryPoint",
    ],
  },
];
// Pass "safe7579" to regenerate just this fixture from the upstream artifacts
// checked in at SAFE7579_FIXTURE_ROOT and an unpacked npm pack
// @account-abstraction/contracts@0.7.0 at ENTRYPOINT07_FIXTURE_ROOT.
const selected = process.argv[2];
if (
  selected &&
  ![...sources.map(({ name }) => name), "safe7579"].includes(selected)
)
  throw new Error(`Unknown fixture ${selected}`);
for (const source of sources) {
  if (selected && selected !== source.name) continue;
  if (!source.root)
    throw new Error(
      `Set ${source.name.toUpperCase()}_FIXTURE_ROOT to the pinned upstream checkout`,
    );
  const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: source.root,
    encoding: "utf8",
  }).trim();
  if (revision !== source.revision)
    throw new Error(`Unexpected ${source.name} revision ${revision}`);
  const contracts = Object.fromEntries(
    source.contracts.map((name) => {
      const artifact = JSON.parse(
        readFileSync(`${source.root}/out/${name}.sol/${name}.json`, "utf8"),
      );
      return [name, { abi: artifact.abi, bytecode: artifact.bytecode.object }];
    }),
  );
  writeFileSync(
    new URL(
      `../packages/test-utils/src/onchain/fixtures/${source.name}.json`,
      import.meta.url,
    ),
    `${JSON.stringify(
      {
        provenance: {
          repository: source.repository,
          revision,
          compiler: source.compiler,
          settings: {
            optimizer: true,
            optimizerRuns: source.optimizerRuns,
            viaIR: true,
            evmVersion: "cancun",
          },
          license: "MIT",
          note: "Creation bytecode; deploy normally so constructors, immutables and validators remain authentic. Nexus uses Cancun target and PREP commit from its yarn.lock.",
        },
        contracts,
      },
      null,
      2,
    )}\n`,
  );
}

function pinnedArtifact(path: string, sha256: string) {
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw new Error(`Unexpected fixture contents at ${path}`);
  return JSON.parse(bytes.toString("utf8"));
}

if (!selected || selected === "safe7579") {
  const root = process.env.SAFE7579_FIXTURE_ROOT;
  const entryPointRoot = process.env.ENTRYPOINT07_FIXTURE_ROOT;
  if (!root || !entryPointRoot)
    throw new Error("Set SAFE7579_FIXTURE_ROOT and ENTRYPOINT07_FIXTURE_ROOT");
  const revision = "1d7e41b2782b0a78b31df486c335debb4bf3b386";
  if (
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim() !== revision
  )
    throw new Error("Unexpected Safe7579 revision");
  const safeRoot = new URL(
    "../modules/safe/node_modules/@safe-global/safe-smart-account/build/artifacts/contracts/",
    import.meta.url,
  );
  const hashes = {
    Safe7579:
      "5e40d3584872cd8bc0cea680f720a69c1cc49656e3f69e796deed718bb7cd37c",
    Safe: "6bf7c1e86f9c6af3e70e96538002258aeb89846dffd73cf04906d622872cc2e5",
    SafeProxy:
      "43a43cf56d550a0596ef461dadffc2721bd998f8cd74df0ef1ca5685b8f93851",
    EntryPoint:
      "952e7ce1e69354b9e80d0e68e0cbcc64f9304dd25c17170c3732114ea5421b04",
  };
  const adapter = pinnedArtifact(
    `${root}/artifacts/Safe7579/Safe7579.json`,
    hashes.Safe7579,
  );
  const entryPoint = pinnedArtifact(
    `${entryPointRoot}/artifacts/EntryPoint.json`,
    hashes.EntryPoint,
  );
  const safe = pinnedArtifact(
    new URL("Safe.sol/Safe.json", safeRoot).pathname,
    hashes.Safe,
  );
  const proxy = pinnedArtifact(
    new URL("proxies/SafeProxy.sol/SafeProxy.json", safeRoot).pathname,
    hashes.SafeProxy,
  );
  const fixture = {
    provenance: {
      repository: "https://github.com/rhinestonewtf/safe7579",
      revision,
      compiler: adapter.metadata.compiler.version,
      settings: {
        optimizer: adapter.metadata.settings.optimizer,
        evmVersion: adapter.metadata.settings.evmVersion,
        bytecodeHash: adapter.metadata.settings.metadata.bytecodeHash,
      },
      dependencies: {
        Safe7579:
          "Release artifact with embedded Safe7579DCUtil. Compiler inputs including dependencies in artifacts/Safe7579/verify.json (MIT repository, individual source licenses apply).",
        SafeAndProxy: "@safe-global/safe-smart-account@1.5.0 (LGPL-3.0)",
        EntryPoint:
          "@account-abstraction/contracts@0.7.0 (MIT), mainnet deployment 0x5c81ea86f6c54481d3e21c78675b4f1d985c1fa62b678dcdfdf7934ddd6e127e",
        K1Validator: "Reused from nexus.json",
      },
      artifactSha256: hashes,
    },
    contracts: {
      Safe7579: { abi: adapter.abi, bytecode: adapter.bytecode.object },
      Safe: { bytecode: safe.bytecode },
      SafeProxy: { bytecode: proxy.bytecode },
      EntryPoint: { bytecode: entryPoint.bytecode },
    },
  };
  writeFileSync(
    new URL(
      "../packages/test-utils/src/onchain/fixtures/safe7579.json",
      import.meta.url,
    ),
    `${JSON.stringify(fixture, null, 2)}\n`,
  );
}
