import { chainLabel, ErrorException, ErrorNotFound } from "@evmcrispr/sdk";
import {
  isRuntimeValue,
  type RuntimeValue,
  smartDataAction,
  smartFunctionData,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { encodePacked, parseAbi, zeroAddress } from "viem";
import type Swaps from "../..";
import type { V3Deployment } from "../../addresses";
import { WRAPPED_NATIVE } from "../../addresses";
import type {
  Quote,
  QuoteRequest,
  SwapPlan,
  SwapRequest,
  VenueAdapter,
} from "../types";
import { bestRoute, searchRoutes } from "./route/search";

// SwapRouter02 sentinel: recipient meaning "the router itself" (used to
// hold WETH for a trailing unwrapWETH9 call).
const ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";

const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function exactOutput((bytes path, address recipient, uint256 amountOut, uint256 amountInMaximum) params) payable returns (uint256 amountIn)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function refundETH() payable",
]);

/** A quoted V3 route: hop tokens plus the fee tier of each hop. */
export interface V3Route {
  tokens: Address[];
  fees: number[];
}

export async function quoteV3(
  module: Swaps,
  venueName: string,
  deployments: Record<number, V3Deployment>,
  req: QuoteRequest,
): Promise<Quote> {
  const client = await module.getClient();
  const deployment = deployments[req.chainId];
  if (!deployment) {
    throw new ErrorNotFound(
      `${venueName} is not deployed on ${chainLabel(req.chainId)}`,
    );
  }
  const code = await client.getCode({ address: deployment.router });
  if (!code || code === "0x") {
    throw new ErrorNotFound(
      `${venueName} router ${deployment.router} has no code on ${chainLabel(req.chainId)}`,
    );
  }
  const wrapped = WRAPPED_NATIVE[req.chainId];
  if (
    !wrapped &&
    (req.tokenIn === zeroAddress || req.tokenOut === zeroAddress)
  ) {
    throw new ErrorNotFound(
      `no wrapped-native token known for ${chainLabel(req.chainId)}`,
    );
  }

  const sources = { v3: deployment };
  const routes = await searchRoutes(module, sources, req);
  const best = await bestRoute(
    module,
    sources,
    req,
    routes,
    () => V3_ROUTER_GAS,
    venueName,
  );
  const route: V3Route = {
    tokens: [best.hops[0].tokenIn, ...best.hops.map((h) => h.tokenOut)],
    fees: best.hops.map((h) => h.fee),
  };
  return { amountIn: best.amountIn, amountOut: best.amountOut, route };
}

/** Gas SwapRouter02 adds to a route's swaps. */
const V3_ROUTER_GAS = 30_000n;

/** Pack a V3 route as the router expects: token(20) fee(3) token(20)...
 *  exactOutput paths are encoded in reverse (output token first). */
function encodePath(route: V3Route, reverse: boolean): `0x${string}` {
  const tokens = reverse ? [...route.tokens].reverse() : route.tokens;
  const fees = reverse ? [...route.fees].reverse() : route.fees;
  const types: ("address" | "uint24")[] = ["address"];
  const values: (Address | number)[] = [tokens[0]];
  for (let i = 0; i < fees.length; i++) {
    types.push("uint24", "address");
    values.push(fees[i], tokens[i + 1]);
  }
  return encodePacked(types, values);
}

export function buildV3Swap(
  deployment: V3Deployment,
  route: V3Route,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  const nativeIn = req.tokenIn === zeroAddress;
  const nativeOut = req.tokenOut === zeroAddress;
  const swapRecipient = nativeOut ? ADDRESS_THIS : req.recipient;
  const calls: (`0x${string}` | RuntimeValue)[] = [];

  if (req.kind === "exactIn") {
    if (route.fees.length === 1) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: route.tokens[0],
              tokenOut: route.tokens[1],
              fee: route.fees[0],
              recipient: swapRecipient,
              amountIn: req.amount,
              amountOutMinimum: req.limit,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      );
    } else {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactInput",
          args: [
            {
              path: encodePath(route, false),
              recipient: swapRecipient,
              amountIn: req.amount,
              amountOutMinimum: req.limit,
            },
          ],
        }),
      );
    }
    if (nativeOut) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "unwrapWETH9",
          args: [req.limit, req.recipient],
        }),
      );
    }
  } else {
    if (route.fees.length === 1) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactOutputSingle",
          args: [
            {
              tokenIn: route.tokens[0],
              tokenOut: route.tokens[1],
              fee: route.fees[0],
              recipient: swapRecipient,
              amountOut: req.amount,
              amountInMaximum: req.limit,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      );
    } else {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactOutput",
          args: [
            {
              path: encodePath(route, true),
              recipient: swapRecipient,
              amountOut: req.amount,
              amountInMaximum: req.limit,
            },
          ],
        }),
      );
    }
    if (nativeOut) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "unwrapWETH9",
          args: [req.amount, req.recipient],
        }),
      );
    }
    if (nativeIn) {
      // Return the unspent portion of msg.value.
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "refundETH",
        }),
      );
    }
  }

  const data = smartFunctionData(module, {
    abi: routerAbi,
    functionName: "multicall",
    args: [req.deadline, calls],
  });
  const inputAmount = req.kind === "exactIn" ? req.amount : req.limit;

  return {
    ...(nativeIn
      ? {}
      : { approvalTarget: deployment.router, approvalAmount: inputAmount }),
    actions: [
      smartDataAction(
        deployment.router,
        data,
        nativeIn ? inputAmount : undefined,
      ),
    ],
  };
}

/** Build a VenueAdapter for a UniswapV3-style deployment set. */
export function makeV3Venue(
  name: string,
  deployments: Record<number, V3Deployment>,
): VenueAdapter {
  return {
    name,
    kind: "onchain",
    supportsExactOut: true,
    supports: (chainId) => chainId in deployments,

    async quote(module, req) {
      return quoteV3(module, name, deployments, req);
    },

    async buildSwap(module, req) {
      let route = req.quote?.route as V3Route | undefined;
      if (req.fee !== undefined) {
        if (!Number.isInteger(req.fee) || req.fee < 0 || req.fee >= 2 ** 24)
          throw new ErrorException("--fee must fit uint24");
        const wrapped = WRAPPED_NATIVE[req.chainId];
        route = {
          tokens: [
            req.tokenIn === zeroAddress ? wrapped : req.tokenIn,
            req.tokenOut === zeroAddress ? wrapped : req.tokenOut,
          ],
          fees: [req.fee],
        };
      }
      if (!route) {
        if (isRuntimeValue(req.amount))
          throw new ErrorException(
            "runtime V3 swaps require --fee and an explicit --min/--max bound",
          );
        route = (
          await quoteV3(module, name, deployments, {
            ...req,
            amount: req.amount,
          })
        ).route as V3Route;
      }
      return buildV3Swap(deployments[req.chainId], route, req, module);
    },
  };
}
