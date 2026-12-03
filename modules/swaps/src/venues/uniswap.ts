import { ErrorException } from "@evmcrispr/sdk";
import { UNISWAP_V4 } from "../addresses";
import { buildSearchedSwap, routeFor, searchUniswap } from "./lib/route/venue";
import type { VenueAdapter } from "./types";

const PROTOCOLS = ["v2", "v3", "v4"] as const;

/**
 * Uniswap as its app routes: V2, V3 and V4 pools searched together, a
 * route free to mix them, ranked by what it delivers once its gas is paid.
 */
const uniswap: VenueAdapter = {
  name: "Uniswap",
  kind: "onchain",
  supportsExactOut: true,
  // The Universal Router runs its mixed routes.
  supports: (chainId) => chainId in UNISWAP_V4,

  async quote(module, req) {
    return searchUniswap(module, "Uniswap", [...PROTOCOLS], req);
  },

  async buildSwap(module, req) {
    if (req.fee !== undefined)
      throw new ErrorException(
        "--fee picks one pool of one Uniswap version: use it with --using UniswapV3 or UniswapV4",
      );
    const route = await routeFor(module, "Uniswap", [...PROTOCOLS], req);
    return buildSearchedSwap(module, route, req);
  },
};

export default uniswap;
