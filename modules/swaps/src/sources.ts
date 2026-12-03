import { chainLabel, ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import type { V2Deployment, V3Deployment, V4Deployment } from "./addresses";
import {
  HONEYSWAP,
  SUSHISWAP_V2,
  UNISWAP_V2,
  UNISWAP_V3,
  UNISWAP_V4,
} from "./addresses";

/**
 * The liquidity a swap searches: every deployment of a Uniswap-compatible
 * pool family on the chain. A source is one deployment of one protocol; a
 * family is the sources one exchange runs (Uniswap's V2, V3 and V4).
 */

export type Protocol = "v2" | "v3" | "v4";

interface SourceDef<D> {
  name: string;
  family: string;
  protocol: Protocol;
  deployments: Record<number, D>;
}

const SOURCE_DEFS = [
  {
    name: "uniswap-v2",
    family: "uniswap",
    protocol: "v2",
    deployments: UNISWAP_V2,
  } satisfies SourceDef<V2Deployment>,
  {
    name: "uniswap-v3",
    family: "uniswap",
    protocol: "v3",
    deployments: UNISWAP_V3,
  } satisfies SourceDef<V3Deployment>,
  {
    name: "uniswap-v4",
    family: "uniswap",
    protocol: "v4",
    deployments: UNISWAP_V4,
  } satisfies SourceDef<V4Deployment>,
  {
    name: "sushiswap-v2",
    family: "sushiswap",
    protocol: "v2",
    deployments: SUSHISWAP_V2,
  } satisfies SourceDef<V2Deployment>,
  {
    name: "honeyswap",
    family: "honeyswap",
    protocol: "v2",
    deployments: HONEYSWAP,
  } satisfies SourceDef<V2Deployment>,
] as const;

/** Every source's name, on any chain. */
export const SOURCE_NAMES: string[] = SOURCE_DEFS.map((def) => def.name);

export type Source =
  | { name: string; family: string; protocol: "v2"; deployment: V2Deployment }
  | { name: string; family: string; protocol: "v3"; deployment: V3Deployment }
  | { name: string; family: string; protocol: "v4"; deployment: V4Deployment };

/** What a source deploys, by protocol. */
export interface RouteSources {
  v2?: V2Deployment & { name: string };
  v3?: V3Deployment & { name: string };
  v4?: V4Deployment & { name: string };
}

/**
 * The sources one router can run together. Uniswap's Universal Router
 * runs its V2, V3 and V4 pools in one route; any other family's route
 * stays on one of its sources and runs through that source's router.
 */
export interface SourceGroup {
  family: string;
  sources: RouteSources;
  /** The router that may mix this group's protocols in one route. */
  universalRouter?: Address;
}

/** Every source on a chain. */
export function chainSources(chainId: number): Source[] {
  return SOURCE_DEFS.filter((def) => chainId in def.deployments).map(
    (def) =>
      ({
        name: def.name,
        family: def.family,
        protocol: def.protocol,
        deployment: (def.deployments as Record<number, unknown>)[chainId],
      }) as Source,
  );
}

/** Names `--only` takes: every source and every family. */
export function sourceNames(chainId?: number): string[] {
  const defs =
    chainId === undefined
      ? SOURCE_DEFS
      : SOURCE_DEFS.filter((def) => chainId in def.deployments);
  return [...new Set(defs.flatMap((def) => [def.family, def.name]))].sort();
}

/**
 * The sources a swap searches: all of the chain's, or those `--only` names
 * (a family names all its sources).
 */
export function selectSources(chainId: number, only?: string[]): Source[] {
  const available = chainSources(chainId);
  if (!available.length)
    throw new ErrorException(
      `no swap source is deployed on ${chainLabel(chainId)}`,
    );
  if (!only?.length) return available;
  const known = new Set(sourceNames());
  const picked = new Set<Source>();
  for (const raw of only) {
    const name = String(raw).toLowerCase();
    if (!known.has(name))
      throw new ErrorException(
        `--only takes ${sourceNames().join(", ")}; got ${raw}`,
      );
    const matches = available.filter(
      (s) => s.name === name || s.family === name,
    );
    if (!matches.length)
      throw new ErrorException(
        `${name} is not deployed on ${chainLabel(chainId)} (available: ${sourceNames(chainId).join(", ")})`,
      );
    for (const s of matches) picked.add(s);
  }
  return available.filter((s) => picked.has(s));
}

/** Sources gathered by the router that can run them together. */
export function groupSources(sources: Source[]): SourceGroup[] {
  const groups: SourceGroup[] = [];
  for (const source of sources) {
    // Only Uniswap's own pools share a router across protocols.
    const shared = source.family === "uniswap";
    let group = shared
      ? groups.find((g) => g.family === source.family)
      : undefined;
    if (!group) {
      group = { family: source.family, sources: {} };
      groups.push(group);
    }
    const entry = { ...source.deployment, name: source.name };
    if (source.protocol === "v2")
      group.sources.v2 = entry as V2Deployment & {
        name: string;
      };
    else if (source.protocol === "v3")
      group.sources.v3 = entry as V3Deployment & { name: string };
    else {
      group.sources.v4 = entry as V4Deployment & { name: string };
      group.universalRouter = (
        source.deployment as V4Deployment
      ).universalRouter;
    }
  }
  // The Universal Router also runs a group's V2 and V3 pools only where
  // the group has V4 (Uniswap's Universal Router is deployed with it).
  return groups;
}

/** The source a hop names, on the chain. */
export function sourceByName(chainId: number, name: string): Source {
  const source = chainSources(chainId).find((s) => s.name === name);
  if (!source)
    throw new ErrorException(
      `${name} is not deployed on ${chainLabel(chainId)}`,
    );
  return source;
}
