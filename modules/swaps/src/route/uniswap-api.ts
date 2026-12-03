import type { Param } from "@evmcrispr/sdk";
import { ErrorException, Num } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "..";
import type { QuoteRequest } from "../types";

/**
 * Uniswap's Trading API, the router behind the Uniswap app: it routes over
 * V2, V3 and V4 pools and can split an order between paths. Only its route
 * is used, as `--via` records: the swap is built from the pools and every
 * one is checked on the chain, so nothing the API writes is signed or sent.
 */

const BASE_URL = "https://trade-api.gateway.uniswap.org/v1";

// Chains the API routes that the swaps module covers.
export const UNISWAP_API_CHAINS = new Set([1, 10, 137, 8453, 42161]);

interface ApiToken {
  address: Address;
}

interface ApiPool {
  type: "v2-pool" | "v3-pool" | "v4-pool" | string;
  address: string;
  tokenIn: ApiToken;
  tokenOut: ApiToken;
  fee?: string;
  tickSpacing?: string;
  hooks?: Address;
  amountIn?: string;
  amountOut?: string;
}

interface QuoteResponse {
  routing: string;
  quote: { route?: ApiPool[][] };
}

async function post<T>(module: Swaps, path: string, body: unknown): Promise<T> {
  const apiKey = module.getConfigBinding("uniswapApiKey");
  if (!apiKey)
    throw new ErrorException(
      "@swaps:uniswapRoute needs an API key: set $swaps:uniswapApiKey to a key from the Uniswap developer portal (developers.uniswap.org)",
    );
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        "x-api-key": String(apiKey),
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new ErrorException(
      `Uniswap's API request failed: ${err instanceof Error ? err.message : err}`,
    );
  }
  if (!res.ok) {
    const text = await res.text();
    let detail = text.slice(0, 200);
    try {
      detail = JSON.parse(text).detail ?? detail;
    } catch {}
    throw new ErrorException(
      `Uniswap's API ${path.slice(1)} failed (HTTP ${res.status}): ${detail}`,
    );
  }
  return res.json() as Promise<T>;
}

/** The API's best route for a swap, its pools as `--via` records. */
export async function fetchUniswapRoute(
  module: Swaps,
  req: QuoteRequest,
): Promise<Param[]> {
  const response = await post<QuoteResponse>(module, "/quote", {
    type: req.kind === "exactIn" ? "EXACT_INPUT" : "EXACT_OUTPUT",
    amount: req.amount.toString(),
    tokenInChainId: req.chainId,
    tokenOutChainId: req.chainId,
    // The API takes the zero address for the native currency.
    tokenIn: req.tokenIn,
    tokenOut: req.tokenOut,
    // Any address: only the route is used.
    swapper: "0x1000000000000000000000000000000000000001",
    routingPreference: "BEST_PRICE",
    protocols: ["V2", "V3", "V4"],
  });
  if (response.routing !== "CLASSIC" || !response.quote.route?.length)
    throw new ErrorException(
      `Uniswap's API answered with a ${response.routing} quote, which has no pool route`,
    );
  return toVia(response.quote.route, req.kind);
}

/** An API route as `--via`: one path as its pools, several as split
 *  paths weighed by the amount each takes. */
export function toVia(route: ApiPool[][], kind: QuoteRequest["kind"]): Param[] {
  const paths = route.map((path) => path.map(poolRecord));
  if (paths.length === 1) return paths[0];
  if (kind === "exactOut")
    throw new ErrorException(
      "Uniswap's API split this exact-output route, which a swap cannot run: buy the amount in parts, or sell an exact input",
    );
  return route.map((path, i) => [
    ["share", Num.fromBigInt(BigInt(path[0].amountIn ?? "0"))],
    ["hops", paths[i]],
  ]);
}

function poolRecord(pool: ApiPool): Param {
  if (pool.type === "v2-pool" || pool.type === "v3-pool")
    return [["pool", pool.address]];
  if (pool.type === "v4-pool")
    return [
      ["in", pool.tokenIn.address],
      ["out", pool.tokenOut.address],
      ["fee", Num.fromBigInt(BigInt(pool.fee ?? "0"))],
      ["tickSpacing", Num.fromBigInt(BigInt(pool.tickSpacing ?? "0"))],
      ["hooks", pool.hooks ?? zeroAddress],
    ];
  throw new ErrorException(
    `Uniswap's API routed through a ${pool.type}, which a swap cannot run`,
  );
}
