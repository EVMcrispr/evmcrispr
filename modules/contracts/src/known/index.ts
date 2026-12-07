import type { KnownSet } from "./types";

/**
 * The sets `contracts:install` knows, in the order they go on a chain when
 * several are named: the deployer first, the other presigned creations,
 * then the replays through the deployer.
 */
export const KNOWN_SETS = [
  "create2",
  "multicall3",
  "createx",
  "smart-batches",
  "assertions",
  "entrypoint",
  "permit2",
  "safe",
] as const;

export type KnownSetName = (typeof KNOWN_SETS)[number];

export const KNOWN_SET_DESCRIPTIONS: Record<KnownSetName, string> = {
  create2: "The Arachnid CREATE2 deployer (0x4e59…956C)",
  multicall3: "Multicall3 (0xcA11…CA11)",
  createx: "CreateX (0xba5E…a5Ed), the CREATE2/CREATE3 factory",
  "smart-batches":
    "The ERC-8211 composable executor and its storage, which batch !(...) runs through",
  assertions:
    "EVMcrispr's assertions contracts: core, Operations, Collections, Expressions",
  entrypoint: "ERC-4337 EntryPoint v0.7 and v0.8",
  permit2: "Uniswap's Permit2",
  safe: "Safe v1.5.0, at the addresses of its CREATE2 deployment (salt 0 through the Arachnid deployer)",
};

// Each set's data is loaded only when it is installed.
const LOADERS: Record<KnownSetName, () => Promise<{ default: unknown }>> = {
  create2: () => import("./sets/create2.json"),
  multicall3: () => import("./sets/multicall3.json"),
  createx: () => import("./sets/createx.json"),
  "smart-batches": () => import("./sets/smart-batches.json"),
  assertions: () => import("./sets/assertions.json"),
  entrypoint: () => import("./sets/entrypoint.json"),
  permit2: () => import("./sets/permit2.json"),
  safe: () => import("./sets/safe.json"),
};

export const isKnownSet = (name: string): name is KnownSetName =>
  (KNOWN_SETS as readonly string[]).includes(name);

export async function loadKnownSet(name: KnownSetName): Promise<KnownSet> {
  return (await LOADERS[name]()).default as KnownSet;
}
