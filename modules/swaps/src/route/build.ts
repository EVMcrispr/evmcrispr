import {
  chainLabel,
  ErrorException,
  ErrorNotFound,
  tokenLabel,
} from "@evmcrispr/sdk";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "..";
import { WRAPPED_NATIVE } from "../addresses";
import {
  groupSources,
  type RouteSources,
  type SourceGroup,
  selectSources,
  sourceByName,
} from "../sources";
import type { QuoteRequest, SwapPlan, SwapRequest } from "../types";
import {
  bestRoute,
  type FoundRoute,
  type Hop,
  type Protocol,
  quotePath,
  type SwapRoute,
  searchRoutes,
  singleProtocol,
} from "./search";
import { buildUniversalSwap, universalOverheadGas } from "./universal";
import { buildV2Swap } from "./v2";
import { buildV3Swap } from "./v3";

/** Gas a source's own router (a V2 router, SwapRouter02) adds to a route. */
const OWN_ROUTER_GAS = 30_000n;

export interface RouteQuote {
  amountIn: bigint;
  amountOut: bigint;
  route: SwapRoute;
}

function requireWrapped(
  req: Pick<QuoteRequest, "chainId" | "tokenIn" | "tokenOut">,
) {
  if (
    !WRAPPED_NATIVE[req.chainId] &&
    (req.tokenIn === zeroAddress || req.tokenOut === zeroAddress)
  )
    throw new ErrorNotFound(
      `no wrapped-native token known for ${chainLabel(req.chainId)}`,
    );
}

/** The routes a group's pools offer: an exact input on Uniswap's pools may
 *  mix their versions (the Universal Router runs it); anything else stays
 *  on one source. */
async function groupRoutes(
  module: Swaps,
  group: SourceGroup,
  req: QuoteRequest,
): Promise<FoundRoute[]> {
  const versions = Object.keys(group.sources) as Protocol[];
  if (group.universalRouter && req.kind === "exactIn")
    return searchRoutes(module, group.sources, req, {
      mixForms: true,
      modes: versions.length > 1 ? ["mixed", ...versions] : ["mixed"],
    });
  const routes = await searchRoutes(module, group.sources, req, {
    modes: versions,
  });
  // An exact output stays on one source; V4 alone needs the Universal
  // Router, V2 and V3 run through their own.
  return routes.filter((r) => {
    const protocol = singleProtocol(r);
    return protocol && (protocol !== "v4" || group.universalRouter);
  });
}

/** Gas a route costs on top of its swaps, by the router that runs it. */
function overheadGas(route: FoundRoute): bigint {
  const protocol = singleProtocol(route);
  return protocol === "v2" || protocol === "v3"
    ? OWN_ROUTER_GAS
    : universalOverheadGas(route);
}

/** Every source's pools merged, to price gas in the token a route is
 *  measured in. */
function pricingSources(groups: SourceGroup[]): RouteSources {
  const all: RouteSources = {};
  for (const g of groups) {
    all.v2 ??= g.sources.v2;
    all.v3 ??= g.sources.v3;
    all.v4 ??= g.sources.v4;
  }
  return all;
}

/**
 * The best route of a swap over the chain's sources (or those `only`
 * names): every source searched, each route ranked by what it delivers
 * once its gas is paid.
 */
export async function findRoute(
  module: Swaps,
  req: QuoteRequest,
  only?: string[],
): Promise<RouteQuote> {
  requireWrapped(req);
  const groups = groupSources(selectSources(req.chainId, only));
  const routes = (
    await Promise.all(groups.map((g) => groupRoutes(module, g, req)))
  ).flat();
  if (!routes.length)
    throw new ErrorNotFound(
      `${only?.length ? `${only.join(", ")} has no` : "no swap source has a"} liquidity path from ${await tokenLabel(module, req.tokenIn)} to ${await tokenLabel(module, req.tokenOut)} on ${chainLabel(req.chainId)}`,
    );
  const best = await bestRoute(
    module,
    pricingSources(groups),
    req,
    routes,
    overheadGas,
    "",
  );
  return {
    amountIn: best.amountIn,
    amountOut: best.amountOut,
    route: { paths: [{ hops: best.hops }] },
  };
}

function hopSources(chainId: number) {
  return (hop: Hop): RouteSources => {
    const source = sourceByName(chainId, hop.source);
    return {
      [source.protocol]: { ...source.deployment, name: source.name },
    } as RouteSources;
  };
}

/** Quote a given route: each path on its share of the amount (the last on
 *  what is left), exact output on its one path. */
export async function quoteRoute(
  module: Swaps,
  route: SwapRoute,
  req: QuoteRequest,
): Promise<RouteQuote> {
  const total = route.paths.reduce((s, p) => s + (p.share ?? 0n), 0n);
  let left = req.amount;
  let amountIn = 0n;
  let amountOut = 0n;
  for (const [i, path] of route.paths.entries()) {
    const last = i === route.paths.length - 1;
    const amount =
      route.paths.length === 1 || last
        ? left
        : (req.amount * (path.share ?? 0n)) / total;
    left -= amount;
    const quoted = await quotePath(
      module,
      path.hops,
      hopSources(req.chainId),
      amount,
      req.kind,
    );
    if (!quoted)
      throw new ErrorNotFound(
        `the route given with --via cannot take ${route.paths.length > 1 ? `path ${i + 1}'s share` : "the amount"}: a pool on it does not answer or has too little liquidity`,
      );
    amountIn += quoted.amountIn;
    amountOut += quoted.amountOut;
  }
  return { amountIn, amountOut, route };
}

/** The router a route runs through: a route on one source alone through
 *  that source's own router (V4 excepted), anything else through
 *  Uniswap's Universal Router, which runs only Uniswap's pools. */
export function buildRoute(
  module: Swaps,
  route: SwapRoute,
  req: SwapRequest,
): SwapPlan {
  const [only] = route.paths;
  const protocol = route.paths.length === 1 && singleProtocol(only);
  if (protocol === "v2" || protocol === "v3") {
    const source = sourceByName(req.chainId, only.hops[0].source);
    const path: Address[] = [
      only.hops[0].tokenIn,
      ...only.hops.map((h) => h.tokenOut),
    ];
    if (source.protocol === "v2")
      return buildV2Swap(source.deployment.router, path, req);
    if (source.protocol === "v3")
      return buildV3Swap(
        source.deployment,
        { tokens: path, fees: only.hops.map((h) => h.fee) },
        req,
        module,
      );
  }
  const hops = route.paths.flatMap((p) => p.hops);
  const foreign = hops.find(
    (h) => sourceByName(req.chainId, h.source).family !== "uniswap",
  );
  if (foreign)
    throw new ErrorException(
      `a route that mixes sources or splits runs on Uniswap's Universal Router, which cannot use ${foreign.source}'s pools`,
    );
  const v4 = sourceByName(req.chainId, "uniswap-v4");
  if (v4.protocol !== "v4")
    throw new ErrorException(
      `the Universal Router is not deployed on ${chainLabel(req.chainId)}`,
    );
  return buildUniversalSwap(v4.deployment.universalRouter, route, req, module);
}
