import { chainLabel, ErrorException, ErrorNotFound } from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { zeroAddress } from "viem";
import type Swaps from "../../..";
import {
  UNISWAP_V2,
  UNISWAP_V3,
  UNISWAP_V4,
  WRAPPED_NATIVE,
} from "../../../addresses";
import type { Quote, QuoteRequest, SwapPlan, SwapRequest } from "../../types";
import { buildV2Swap } from "../v2";
import { buildV3Swap } from "../v3";
import {
  bestRoute,
  type FoundRoute,
  type Protocol,
  type RouteSources,
  searchRoutes,
  singleProtocol,
} from "./search";
import { buildUniversalSwap, universalOverheadGas } from "./universal";

/** Gas a version's own router (V2 router, SwapRouter02) adds to a route. */
const OWN_ROUTER_GAS = 30_000n;

/** The Uniswap deployments a venue searches on a chain. */
export function uniswapSources(
  chainId: number,
  protocols: Protocol[],
): RouteSources {
  return {
    ...(protocols.includes("v2") && UNISWAP_V2[chainId]
      ? { v2: UNISWAP_V2[chainId] }
      : {}),
    ...(protocols.includes("v3") && UNISWAP_V3[chainId]
      ? { v3: UNISWAP_V3[chainId] }
      : {}),
    ...(protocols.includes("v4") && UNISWAP_V4[chainId]
      ? { v4: UNISWAP_V4[chainId] }
      : {}),
  };
}

/** Gas a route costs on top of its swaps, by the router that runs it. */
export function overheadGas(route: FoundRoute): bigint {
  const protocol = singleProtocol(route);
  return protocol === "v2" || protocol === "v3"
    ? OWN_ROUTER_GAS
    : universalOverheadGas(route);
}

/**
 * Search the route of a swap over a venue's Uniswap versions: an exact
 * input may mix them (the Universal Router runs it), an exact output stays
 * on one version at a time, each searched on its own.
 */
export async function searchUniswap(
  module: Swaps,
  venueName: string,
  protocols: Protocol[],
  req: QuoteRequest,
): Promise<Quote & { route: FoundRoute }> {
  const sources = uniswapSources(req.chainId, protocols);
  if (!Object.keys(sources).length)
    throw new ErrorNotFound(
      `${venueName} is not deployed on ${chainLabel(req.chainId)}`,
    );
  if (
    !WRAPPED_NATIVE[req.chainId] &&
    (req.tokenIn === zeroAddress || req.tokenOut === zeroAddress)
  )
    throw new ErrorNotFound(
      `no wrapped-native token known for ${chainLabel(req.chainId)}`,
    );
  const client = await module.getClient();
  if (sources.v4) {
    const code = await client.getCode({
      address: sources.v4.universalRouter,
    });
    if (!code || code === "0x")
      throw new ErrorNotFound(
        `${venueName} router ${sources.v4.universalRouter} has no code on ${chainLabel(req.chainId)}`,
      );
  }

  const versions = Object.keys(sources) as Protocol[];
  const routes =
    req.kind === "exactIn"
      ? await searchRoutes(module, sources, req, {
          mixForms: true,
          modes: versions.length > 1 ? ["mixed", ...versions] : ["mixed"],
        })
      : // An exact output stays on one version.
        (await searchRoutes(module, sources, req, { modes: versions })).filter(
          (r) => singleProtocol(r),
        );
  const best = await bestRoute(
    module,
    sources,
    req,
    routes,
    overheadGas,
    venueName,
  );
  return { amountIn: best.amountIn, amountOut: best.amountOut, route: best };
}

/** A searched route as a swap: a route on V2 or V3 alone through that
 *  version's own router, anything else through the Universal Router. */
export function buildSearchedSwap(
  module: Swaps,
  route: FoundRoute,
  req: SwapRequest,
): SwapPlan {
  const protocol = singleProtocol(route);
  const path = [route.hops[0].tokenIn, ...route.hops.map((h) => h.tokenOut)];
  if (protocol === "v2")
    return buildV2Swap(UNISWAP_V2[req.chainId].router, path, req);
  if (protocol === "v3")
    return buildV3Swap(
      UNISWAP_V3[req.chainId],
      { tokens: path, fees: route.hops.map((h) => h.fee) },
      req,
      module,
    );
  return buildUniversalSwap(
    UNISWAP_V4[req.chainId].universalRouter,
    route,
    req,
    module,
  );
}

/** The route a swap runs: the one quoted for it, or a new search. */
export async function routeFor(
  module: Swaps,
  venueName: string,
  protocols: Protocol[],
  req: SwapRequest,
): Promise<FoundRoute> {
  const quoted = req.quote?.route as FoundRoute | undefined;
  if (quoted?.hops) return quoted;
  const amount = req.amount;
  if (isRuntimeValue(amount))
    throw new ErrorException(
      `${venueName} searches its route when the script is built: an amount known only when it runs needs --using UniswapV3 or UniswapV4 with --fee, and --min/--max`,
    );
  return (await searchUniswap(module, venueName, protocols, { ...req, amount }))
    .route;
}
