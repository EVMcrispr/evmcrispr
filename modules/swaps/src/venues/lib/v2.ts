import {
  chainLabel,
  ErrorNotFound,
  encodeAction,
  tokenLabel,
} from "@evmcrispr/sdk";
import { amountParam, isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type { Address, PublicClient } from "viem";
import { parseAbiItem, zeroAddress } from "viem";
import type Swaps from "../..";
import type { V2Deployment } from "../../addresses";
import { WRAPPED_NATIVE } from "../../addresses";
import type {
  Quote,
  QuoteRequest,
  SwapPlan,
  SwapRequest,
  VenueAdapter,
} from "../types";
import { bestRoute, searchRoutes } from "./route/search";

const getPairAbi = parseAbiItem(
  "function getPair(address tokenA, address tokenB) view returns (address pair)",
);

interface ResolvedRoute {
  /** The paths that exist: the direct pair, the hop through the wrapped
   *  native token, or both. */
  paths: Address[][];
  deployment: V2Deployment;
  wrapped: Address;
}

async function requireDeployment(
  client: PublicClient,
  venueName: string,
  deployments: Record<number, V2Deployment>,
  chainId: number,
): Promise<V2Deployment> {
  const deployment = deployments[chainId];
  if (!deployment) {
    throw new ErrorNotFound(
      `${venueName} is not deployed on ${chainLabel(chainId)}`,
    );
  }
  const code = await client.getCode({ address: deployment.router });
  if (!code || code === "0x") {
    throw new ErrorNotFound(
      `${venueName} router ${deployment.router} has no code on ${chainLabel(chainId)}`,
    );
  }
  return deployment;
}

async function pairExists(
  client: PublicClient,
  factory: Address,
  a: Address,
  b: Address,
): Promise<boolean> {
  const pair = await client.readContract({
    address: factory,
    abi: [getPairAbi],
    functionName: "getPair",
    args: [a, b],
  });
  return pair !== zeroAddress;
}

/** The direct pair and the hop through the wrapped native token, those
 *  that exist. */
async function findPaths(
  module: Swaps,
  client: PublicClient,
  venueName: string,
  deployment: V2Deployment,
  wrapped: Address | undefined,
  tokenIn: Address,
  tokenOut: Address,
): Promise<Address[][]> {
  const { factory } = deployment;
  const paths: Address[][] = [];
  if (await pairExists(client, factory, tokenIn, tokenOut))
    paths.push([tokenIn, tokenOut]);
  if (
    wrapped &&
    tokenIn !== wrapped &&
    tokenOut !== wrapped &&
    (await pairExists(client, factory, tokenIn, wrapped)) &&
    (await pairExists(client, factory, wrapped, tokenOut))
  )
    paths.push([tokenIn, wrapped, tokenOut]);
  if (paths.length) return paths;
  throw new ErrorNotFound(
    `${venueName} has no liquidity path from ${await tokenLabel(module, tokenIn)} to ${await tokenLabel(module, tokenOut)}`,
  );
}

async function resolveRoute(
  module: Swaps,
  venueName: string,
  deployments: Record<number, V2Deployment>,
  req: Pick<QuoteRequest, "chainId" | "tokenIn" | "tokenOut">,
  { listPaths = true }: { listPaths?: boolean } = {},
): Promise<ResolvedRoute> {
  const client = await module.getClient();
  const deployment = await requireDeployment(
    client,
    venueName,
    deployments,
    req.chainId,
  );
  const wrapped = WRAPPED_NATIVE[req.chainId];
  if (
    !wrapped &&
    (req.tokenIn === zeroAddress || req.tokenOut === zeroAddress)
  ) {
    throw new ErrorNotFound(
      `no wrapped-native token known for ${chainLabel(req.chainId)}`,
    );
  }
  const pathIn = req.tokenIn === zeroAddress ? wrapped : req.tokenIn;
  const pathOut = req.tokenOut === zeroAddress ? wrapped : req.tokenOut;
  if (!listPaths) return { paths: [], deployment, wrapped };
  const paths = await findPaths(
    module,
    client,
    venueName,
    deployment,
    wrapped,
    pathIn,
    pathOut,
  );
  return { paths, deployment, wrapped };
}

/** The searched route through this venue's pairs, as a token path. */
async function searchedRoute(
  module: Swaps,
  venueName: string,
  deployment: V2Deployment,
  req: QuoteRequest,
): Promise<Quote & { route: Address[] }> {
  const sources = { v2: deployment };
  const routes = await searchRoutes(module, sources, req);
  const best = await bestRoute(
    module,
    sources,
    req,
    routes,
    () => V2_ROUTER_GAS,
    venueName,
  );
  return {
    amountIn: best.amountIn,
    amountOut: best.amountOut,
    route: [best.hops[0].tokenIn, ...best.hops.map((h) => h.tokenOut)],
  };
}

/** Gas a V2 router adds to a route's swaps. */
const V2_ROUTER_GAS = 30_000n;

export function buildV2Swap(
  router: Address,
  path: Address[],
  req: SwapRequest,
): SwapPlan {
  const nativeIn = req.tokenIn === zeroAddress;
  const nativeOut = req.tokenOut === zeroAddress;
  const pathParam = path as string[];
  const to = req.recipient;
  const deadline = amountParam(req.deadline);

  if (req.kind === "exactIn") {
    const minOut = amountParam(req.limit);
    const amountIn = amountParam(req.amount);
    if (nativeIn) {
      return {
        actions: [
          encodeAction(
            router,
            "swapExactETHForTokens(uint256,address[],address,uint256)",
            [minOut, pathParam, to, deadline],
            { value: req.amount },
          ),
        ],
      };
    }
    const signature = nativeOut
      ? "swapExactTokensForETH(uint256,uint256,address[],address,uint256)"
      : "swapExactTokensForTokens(uint256,uint256,address[],address,uint256)";
    return {
      approvalTarget: router,
      approvalAmount: req.amount,
      actions: [
        encodeAction(router, signature, [
          amountIn,
          minOut,
          pathParam,
          to,
          deadline,
        ]),
      ],
    };
  }

  const amountOut = amountParam(req.amount);
  const maxIn = amountParam(req.limit);
  if (nativeIn) {
    return {
      actions: [
        encodeAction(
          router,
          "swapETHForExactTokens(uint256,address[],address,uint256)",
          [amountOut, pathParam, to, deadline],
          { value: req.limit },
        ),
      ],
    };
  }
  const signature = nativeOut
    ? "swapTokensForExactETH(uint256,uint256,address[],address,uint256)"
    : "swapTokensForExactTokens(uint256,uint256,address[],address,uint256)";
  return {
    approvalTarget: router,
    approvalAmount: req.limit,
    actions: [
      encodeAction(router, signature, [
        amountOut,
        maxIn,
        pathParam,
        to,
        deadline,
      ]),
    ],
  };
}

/** Build a VenueAdapter for a UniswapV2-style router/factory deployment. */
export function makeV2Venue(
  name: string,
  deployments: Record<number, V2Deployment>,
): VenueAdapter {
  return {
    name,
    kind: "onchain",
    supportsExactOut: true,
    supports: (chainId) => chainId in deployments,

    async quote(module, req) {
      const { deployment } = await resolveRoute(
        module,
        name,
        deployments,
        req,
        {
          listPaths: false,
        },
      );
      return searchedRoute(module, name, deployment, req);
    },

    async buildSwap(module, req) {
      let path = req.quote?.route as Address[] | undefined;
      if (!path) {
        const amount = req.amount;
        const runtime = isRuntimeValue(amount);
        const { paths, deployment } = await resolveRoute(
          module,
          name,
          deployments,
          req,
          { listPaths: runtime },
        );
        // A runtime amount cannot be quoted: the first path that exists.
        path = isRuntimeValue(amount)
          ? paths[0]
          : (await searchedRoute(module, name, deployment, { ...req, amount }))
              .route;
      }
      const deployment = deployments[req.chainId];
      return buildV2Swap(deployment.router, path, req);
    },
  };
}
