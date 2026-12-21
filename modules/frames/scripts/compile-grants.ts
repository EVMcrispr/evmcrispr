import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Abi, Hex } from "viem";
import { assembleVerifier } from "./compile-treasury";

const solc = createRequire(import.meta.url)("solc");
const cache = new Map<string, { abi: Abi; bytecode: Hex }>();
const source = (file: string) => new URL(`../${file}`, import.meta.url);

// Compile opt-in deployments separately. Even changing the source set of
// the 12.7 build would invalidate its recorded bytecode hashes.
export function compileGrant(
  name: string,
  verifier = false,
): { abi: Abi; bytecode: Hex } {
  if (!/^[A-Za-z0-9_]+$/.test(name) || !solc.version().startsWith("0.8.28+"))
    throw Error("Unexpected grant build");
  const key = `${name}:${verifier}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const file = existsSync(source(`contracts/${name}.sol`))
    ? `contracts/${name}.sol`
    : `test/fixtures/${name}.sol`;
  const out = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources: { [file]: { content: readFileSync(source(file), "utf8") } },
        settings: {
          evmVersion: "cancun",
          viaIR: true,
          optimizer: { enabled: !verifier },
          outputSelection: {
            [file]: {
              [name]: ["abi", verifier ? "ir" : "evm.bytecode.object"],
            },
          },
        },
      }),
      {
        import: (path: string) =>
          /^(contracts|test\/fixtures)\/[A-Za-z0-9_]+\.sol$/.test(path)
            ? { contents: readFileSync(source(path), "utf8") }
            : { error: `Unknown import ${path}` },
      },
    ),
  );
  for (const e of out.errors ?? [])
    if (e.severity === "error") throw Error(e.formattedMessage);
  const item = out.contracts[file][name];
  const artifact = verifier
    ? assembleVerifier(file, item.ir, item.abi)
    : {
        abi: item.abi as Abi,
        bytecode: `0x${item.evm.bytecode.object}` as Hex,
      };
  cache.set(key, artifact);
  return artifact;
}
