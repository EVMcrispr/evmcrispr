import { ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import type Swaps from "..";
import { findRoute, quoteRoute, type RouteQuote } from "../route/build";
import { resolveVia } from "../route/via";
import { onlyNames } from "./swap";

/** An exact-input quote over the searched route, or the one `via` gives. */
export async function quoteFor(
  module: Swaps,
  {
    tokenIn,
    tokenOut,
    amount,
  }: { tokenIn: Address; tokenOut: Address; amount: bigint },
  { only, via }: { only?: unknown; via?: unknown },
): Promise<RouteQuote> {
  if (only !== undefined && via !== undefined)
    throw new ErrorException("pass only: or via:, not both");
  const chainId = await module.getChainId();
  const req = { chainId, tokenIn, tokenOut, amount, kind: "exactIn" as const };
  if (via !== undefined)
    return quoteRoute(
      module,
      await resolveVia(module, chainId, tokenIn, tokenOut, via),
      req,
    );
  return findRoute(module, req, onlyNames(only));
}
