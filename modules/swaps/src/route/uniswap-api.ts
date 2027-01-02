import { ErrorException, fetchJson, Num } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { isAddress, zeroAddress } from "viem";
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
  return fetchJson<T>(`${BASE_URL}${path}`, {
    service: "Uniswap's API",
    headers: { "x-api-key": String(apiKey) },
    json: body,
    signal: module.context.signal,
  });
}

/** The API's best route for a swap, its pools as `--via` records. */
export async function fetchUniswapRoute(
  module: Swaps,
  req: QuoteRequest,
): Promise<ReturnType<typeof toVia>> {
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
  const route = response?.quote?.route;
  if (response?.routing !== "CLASSIC" || !Array.isArray(route) || !route.length)
    throw new ErrorException(
      `Uniswap's API answered with a ${response?.routing ?? "malformed"} quote, which has no pool route`,
    );
  return toVia(route, req);
}

/** An API route as `--via`: one path as its pools, several as split
 *  paths weighed by the amount each takes. */
function toVia(route: ApiPool[][], { kind, amount }: QuoteRequest) {
  if (route.some((path) => !Array.isArray(path) || !path.length))
    throw new ErrorException("Uniswap's API returned an empty path");
  const paths = route.map((path) => path.map(poolRecord));
  if (paths.length === 1) return paths[0];
  if (kind === "exactOut")
    throw new ErrorException(
      "Uniswap's API split this exact-output route, which a swap cannot run: buy the amount in parts, or sell an exact input",
    );
  const shares = route.map(([pool]) => {
    const share = integer(pool.amountIn, "amountIn");
    if (share <= 0n)
      throw new ErrorException("Uniswap's API returned a zero amountIn");
    return share;
  });
  if (shares.reduce((a, b) => a + b, 0n) !== amount)
    throw new ErrorException(
      "Uniswap's API split does not match the requested amount",
    );
  return shares.map((share, i) => [
    ["share", Num.fromBigInt(share)],
    ["hops", paths[i]],
  ]);
}

function integer(value: unknown, name: string) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
    return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  throw new ErrorException(`Uniswap's API returned an invalid ${name}`);
}

function address(value: unknown, name: string): Address {
  if (typeof value === "string" && isAddress(value, { strict: false }))
    return value;
  throw new ErrorException(`Uniswap's API returned an invalid ${name}`);
}

type PoolRecord = [string, string | Num][];
function poolRecord(pool: ApiPool): PoolRecord {
  if (pool?.type === "v2-pool" || pool?.type === "v3-pool")
    return [["pool", address(pool.address, "pool address")]];
  if (pool?.type === "v4-pool")
    return [
      ["in", address(pool.tokenIn?.address, "tokenIn")],
      ["out", address(pool.tokenOut?.address, "tokenOut")],
      ["fee", Num.fromBigInt(integer(pool.fee ?? "0", "fee"))],
      [
        "tickSpacing",
        Num.fromBigInt(integer(pool.tickSpacing ?? "0", "tickSpacing")),
      ],
      ["hooks", address(pool.hooks ?? zeroAddress, "hooks")],
    ];
  throw new ErrorException(
    `Uniswap's API routed through a ${pool?.type ?? "malformed pool"}, which a swap cannot run`,
  );
}
