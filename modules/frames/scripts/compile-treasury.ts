import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Abi, Hex } from "viem";

// solc 0.8.28 doesn't expose the draft opcodes in inline assembly. Use Yul's
// verbatim intrinsic to emit the instructions directly in the verifying code.
const solc = createRequire(import.meta.url)("solc");
function compile(
  file: string,
  language: "Solidity" | "Yul",
  content: string,
  outputs: string[],
) {
  const out = JSON.parse(
    solc.compile(
      JSON.stringify({
        language,
        sources: { [file]: { content } },
        settings: {
          evmVersion: "cancun",
          ...(language === "Solidity"
            ? { viaIR: true }
            : { optimizer: { enabled: true } }),
          outputSelection: { "*": { "*": outputs } },
        },
      }),
      {
        import: (path: string) => {
          if (
            path !== "SafeFramesProfile.sol" &&
            path !== "contracts/SafeFramesProfile.sol"
          )
            return { error: `Unexpected import: ${path}` };
          return {
            contents: readFileSync(
              new URL("../contracts/SafeFramesProfile.sol", import.meta.url),
              "utf8",
            ),
          };
        },
      },
    ),
  );
  for (const e of out.errors ?? [])
    if (e.severity === "error") throw Error(e.formattedMessage);
  return out.contracts[file];
}

export function compileTreasuryExecutor() {
  return compileVerifier("TreasuryExecutor");
}

export function compileKernelFrames() {
  return compileVerifier("KernelFrames");
}

export function compileNexusFrames() {
  return compileVerifier("NexusFrames");
}

export function compileSafeFrames() {
  const verifier = compileVerifier("SafeFrames");
  const file = "test/fixtures/SafeFramesMigration.sol";
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const { abi, evm } = compile(file, "Solidity", source, [
    "abi",
    "evm.bytecode.object",
  ]).SafeFramesMigration;
  return {
    verifier,
    migration: { abi: abi as Abi, bytecode: `0x${evm.bytecode.object}` as Hex },
  };
}

function compileVerifier(
  name: "TreasuryExecutor" | "KernelFrames" | "NexusFrames" | "SafeFrames",
) {
  const file = `${name}.sol`;
  if (!solc.version().startsWith("0.8.28+")) throw Error("Unexpected solc");
  const source = readFileSync(
    new URL(`../contracts/${file}`, import.meta.url),
    "utf8",
  );
  const { ir, abi } = compile(file, "Solidity", source, ["ir", "abi"])[name];
  let yul: string = ir;
  const copiesFrameData =
    name === "TreasuryExecutor" ||
    name === "KernelFrames" ||
    name === "SafeFrames";
  for (const [name, opcode, args, outputs] of [
    ["txParam", "b0", "id", 1],
    ["frameParam", "b3", "i,id", 1],
    ["frameCopy", "b2", "dest,src,len,i", 0],
    ["hasClaim", "b4", "verifier,ptr,len", 1],
    ["approve", "aa", "ptr,len,scope", 0],
  ] as const) {
    if (!copiesFrameData && name === "frameCopy") continue;
    const pattern = new RegExp(
      String.raw`^( +)(function fun_${name}_\d+\(([^)]*)\)(?: -> (\w+))? \{)([\s\S]*?)^\1\}`,
      "gm",
    );
    const matches = [...yul.matchAll(pattern)];
    if (matches.length !== 1)
      throw Error(`Missing or repeated opcode stub ${name}`);
    const [stub, indent, signature, inputs, result, body] = matches[0];
    const vars = inputs.split(", ");
    if (
      vars.map((v) => v.replace(/^var_(\w+)_\d+$/, "$1")).join(",") !== args ||
      Number(!!result) !== outputs ||
      !body.includes("MissingOpcodes()") ||
      !body.includes("revert(")
    )
      throw Error(`Unexpected opcode stub ${name}`);
    const assignment = outputs ? `${result} := ` : "";
    const intrinsic = `verbatim_${vars.length}i_${outputs}o(hex"${opcode}", ${inputs})`;
    yul = yul.replace(
      stub,
      `${indent}${signature} ${assignment}${intrinsic} }`,
    );
  }
  const artifacts = Object.values(
    compile(file, "Yul", yul, ["evm.bytecode.object"]),
  );
  if (artifacts.length !== 1) throw Error("Expected one Yul artifact");
  const [artifact] = artifacts as { evm: { bytecode: { object: string } } }[];
  return {
    abi: abi as Abi,
    bytecode: `0x${artifact.evm.bytecode.object}` as Hex,
  };
}
