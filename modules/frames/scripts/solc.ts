// The compiler of the module's contracts: solc with the EIP-8141 frame
// opcodes as inline-assembly builtins (github.com/chiranjeev13/solidity),
// a native binary that stock solc and solc-js cannot stand in for. One
// release is pinned, each binary by its sha256; it is downloaded once into
// node_modules/.cache. FRAMES_SOLC names another binary to use instead
// (a platform with no release binary, a local build): its output is only
// the committed one if it is the same version.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SOLC_RELEASE = "v0.8.38-eip7906.0";
/** What `solc --version` answers, without the platform. */
export const SOLC_VERSION = "0.8.38-eip7906.0+commit.70a8eb29";

const BINARIES: Record<string, { asset: string; sha256: string }> = {
  "darwin-arm64": {
    asset: "solc-eip7906-macos-arm64",
    sha256: "00e619260e8bb6878d8973d62d7d309802be780007b1800ddecb531c0c74515b",
  },
  "linux-x64": {
    asset: "solc-eip7906-linux-amd64",
    sha256: "9664b89843bccf9be66ee236586298d16fc64e185f2dcfdfd687874a417d428f",
  },
};

const platform = `${process.platform}-${process.arch}`;

/** Whether the contracts can be compiled here. */
export function hasFrameSolc(): boolean {
  return Boolean(process.env.FRAMES_SOLC) || platform in BINARIES;
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** The path of the compiler, downloaded first when it is not there yet. */
export function frameSolc(): string {
  const override = process.env.FRAMES_SOLC;
  if (override) return override;
  const binary = BINARIES[platform];
  if (!binary)
    throw new Error(
      `no ${SOLC_RELEASE} binary for ${platform}: build github.com/chiranjeev13/solidity at that tag and set FRAMES_SOLC to it`,
    );
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    "../node_modules/.cache/frames-solc",
    SOLC_RELEASE,
    binary.asset,
  );
  if (existsSync(path) && sha256(readFileSync(path)) === binary.sha256)
    return path;
  const url = `https://github.com/chiranjeev13/solidity/releases/download/${SOLC_RELEASE}/${binary.asset}`;
  // curl, so the compile stays synchronous for its callers.
  const fetched = spawnSync("curl", ["-fsSL", "--retry", "3", url], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (fetched.status !== 0)
    throw new Error(`cannot download ${url}: ${fetched.stderr}`);
  const digest = sha256(fetched.stdout);
  if (digest !== binary.sha256)
    throw new Error(
      `${url} has sha256 ${digest}, not the pinned ${binary.sha256}`,
    );
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}`;
  writeFileSync(partial, fetched.stdout);
  chmodSync(partial, 0o755);
  renameSync(partial, path);
  return path;
}
