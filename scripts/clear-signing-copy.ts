/**
 * Makes the copy of the registry of clear signing (ERC-7730) that core ships:
 * every descriptor of calls, joined with what it includes, in one compressed
 * file. The same commit gives the same file.
 *
 *     bun scripts/clear-signing-copy.ts <checkout of the registry>
 *
 * The registry is https://github.com/ethereum/clear-signing-erc7730-registry.
 * Its tests are run first, and nothing is written when one fails that uses
 * only what we support.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "bun";
import {
  type ClearSigningCopy,
  COPY_VERSION,
  type Descriptor,
} from "../packages/core/src/clear-signing/types";
import { check } from "./clear-signing/check";
import { compile } from "./clear-signing/compile";
import { readDescriptor } from "./clear-signing/registry";

const OUT = join(
  import.meta.dir,
  "../packages/core/src/clear-signing/_registry.ts",
);

export function makeCopy(root: string, commit: string): ClearSigningCopy {
  const index: Record<string, string> = JSON.parse(
    readFileSync(join(root, "index.calldata.json"), "utf8"),
  );
  const descriptors: Descriptor[] = [];
  const places = new Map<string, number>();
  const contracts: Record<string, number> = {};
  for (const [key, path] of Object.entries(index).sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const address = /^eip155:(\d+):(0x[\da-f]{40})$/i.exec(key);
    if (!address) continue;
    let place = places.get(path);
    if (place === undefined) {
      place = descriptors.length;
      descriptors.push(compile(readDescriptor(root, path)));
      places.set(path, place);
    }
    contracts[`${address[1]}:${address[2].toLowerCase()}`] = place;
  }
  return { version: COPY_VERSION, commit, descriptors, contracts };
}

if (import.meta.main) {
  const [given] = process.argv.slice(2);
  if (!given) throw new Error("bun scripts/clear-signing-copy.ts <checkout>");
  const root = resolve(given);
  const git = Bun.spawnSync(["git", "-C", root, "rev-parse", "HEAD"]);
  const commit = git.stdout.toString().trim();
  if (!/^[\da-f]{40}$/.test(commit)) throw new Error(`${root} is no checkout`);
  const results = await check(root);
  const wrong = results.filter((result) => result.wrong);
  for (const { test, wrong: why } of wrong) console.log(`${test}\n   ${why}`);
  if (wrong.length) throw new Error(`${wrong.length} tests differ`);
  const copy = makeCopy(root, commit);
  const bytes = gzipSync(JSON.stringify(copy), { level: 9 });
  await Bun.write(
    OUT,
    `// Made by scripts/clear-signing-copy.ts from the registry of clear signing
// (ERC-7730, CC0) at ${commit}. Do not edit.
export default "${Buffer.from(bytes).toString("base64")}";
`,
  );
  const count = (of: "unsupported") => results.filter((r) => r[of]).length;
  console.log(
    `${Object.keys(copy.contracts).length} contracts, ${copy.descriptors.length} descriptors, ${Math.round(bytes.length / 1024)} kB; ${results.length - count("unsupported")} tests as expected, ${count("unsupported")} not supported`,
  );
}
