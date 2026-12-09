// The module's contracts are compiled from contracts/*.sol when they are
// deployed, never committed as bytecode: by the solc of
// github.com/chiranjeev13/solidity, which has the EIP-8141 frame opcodes as
// inline-assembly builtins, loaded as soljson like any other solc and pinned
// by its sha256. What it produces is refused unless its keccak256 is the
// codehash pinned here, so sources, compiler and settings are all checked.
import { loadCompiler } from "@evmcrispr/module-contracts/solc";
import { ErrorException, fetchVerifiedNpmFile } from "@evmcrispr/sdk";
import { type Hex, keccak256 } from "viem";
import FrameAccount from "../contracts/FrameAccount.sol" with { type: "text" };
import FrameAccountFactory from "../contracts/FrameAccountFactory.sol" with {
  type: "text",
};
import FrameAccountHegota from "../contracts/FrameAccountHegota.sol" with {
  type: "text",
};
import FrameOpcodes from "../contracts/FrameOpcodes.sol" with { type: "text" };
import FrameSponsor from "../contracts/FrameSponsor.sol" with { type: "text" };
import FrameSponsorHegota from "../contracts/FrameSponsorHegota.sol" with {
  type: "text",
};

const SOLC = {
  longVersion: "0.8.38-eip7906.0+commit.70a8eb29",
  url: "https://github.com/chiranjeev13/solidity/releases/download/v0.8.38-eip7906.0/soljson.js",
  sha256: "0x293f53c78438ecb8bda890c88db2989b4723a3473056db69ec4db00e2bc97ee9",
};

const SOURCES: Record<string, string> = {
  "FrameAccount.sol": FrameAccount,
  "FrameAccountFactory.sol": FrameAccountFactory,
  "FrameAccountHegota.sol": FrameAccountHegota,
  "FrameOpcodes.sol": FrameOpcodes,
  "FrameSponsor.sol": FrameSponsor,
  "FrameSponsorHegota.sol": FrameSponsorHegota,
};

/** keccak256 of each contract's creation code, without constructor arguments. */
export const CODEHASHES = {
  FrameAccount:
    "0xbd72fad8e63743b5f998f592bb19f0f2cb62f2d34af17d6a72b1c660fff56dcc",
  FrameAccountFactory:
    "0x840647d1d3dba6037a2333cd0820b5fba9480c7f9bb16a88a89796fd6dcb6a9c",
  FrameAccountHegota:
    "0xc10bb2443ca3598a4eb3ae2263abe0d390ae0699e2b2331db23f601625cd51f8",
  FrameSponsor:
    "0x98a525217d811d70a48eeab80019d1552306fd192c0bdef912b55f59d3673ec5",
  FrameSponsorHegota:
    "0xc47431fec74b3a0efd79409d9563831124f94ebb4e70fe4885621df7c49bed30",
} as const satisfies Record<string, Hex>;

export type FrameContract = keyof typeof CODEHASHES;

const OPENZEPPELIN = "@openzeppelin/contracts/";
const OPENZEPPELIN_VERSION = "5.6.1";
const IMPORT = /^\s*import\s+(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']\s*;/gm;

/** `unit` and everything it imports, by source unit name: the module's own
 *  files, and OpenZeppelin's from its registry-verified tarball. */
async function addClosure(
  unit: string,
  sources: Record<string, { content: string }>,
): Promise<void> {
  if (unit in sources) return;
  const content = unit.startsWith(OPENZEPPELIN)
    ? new TextDecoder().decode(
        await fetchVerifiedNpmFile({
          name: "@openzeppelin/contracts",
          version: OPENZEPPELIN_VERSION,
          path: unit.slice(OPENZEPPELIN.length),
        }),
      )
    : SOURCES[unit];
  if (content === undefined)
    throw new ErrorException(`cannot import "${unit}"`);
  sources[unit] = { content };
  for (const [, path] of content.matchAll(IMPORT))
    await addClosure(
      path!.startsWith(".")
        ? new URL(path!, `file:///${unit}`).pathname.slice(1)
        : path!,
      sources,
    );
}

/** The compiler's output for `name`: its ABI and creation code. */
export async function compileFrameContract(
  name: string,
): Promise<{ abi: unknown[]; bytecode: Hex }> {
  const sources: Record<string, { content: string }> = {};
  await addClosure(`${name}.sol`, sources);
  const compile = await loadCompiler(SOLC.longVersion, undefined, SOLC);
  const out = JSON.parse(
    await compile(
      JSON.stringify({
        language: "Solidity",
        sources,
        settings: {
          evmVersion: "cancun+eip8141",
          optimizer: { enabled: true, runs: 200 },
          outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
        },
      }),
    ),
  ) as {
    errors?: { severity: string; formattedMessage: string }[];
    contracts?: Record<
      string,
      Record<string, { abi: unknown[]; evm: { bytecode: { object: string } } }>
    >;
  };
  const errors = (out.errors ?? []).filter((e) => e.severity === "error");
  const contract = out.contracts?.[`${name}.sol`]?.[name];
  if (errors.length > 0 || !contract)
    throw new ErrorException(
      `cannot compile ${name}: ${errors.map((e) => e.formattedMessage).join("\n")}`,
    );
  return { abi: contract.abi, bytecode: `0x${contract.evm.bytecode.object}` };
}

const built = new Map<FrameContract, Promise<Hex>>();

/** `name`'s creation code, compiled once and only if it has its pinned
 *  codehash. */
export function creationCode(name: FrameContract): Promise<Hex> {
  let code = built.get(name);
  if (!code) {
    code = compileFrameContract(name).then(({ bytecode }) => {
      if (keccak256(bytecode) !== CODEHASHES[name])
        throw new ErrorException(
          `${name} compiled to codehash ${keccak256(bytecode)}, not the pinned ${CODEHASHES[name]}: it is not deployed`,
        );
      return bytecode;
    });
    built.set(name, code);
    code.catch(() => built.delete(name));
  }
  return code;
}
