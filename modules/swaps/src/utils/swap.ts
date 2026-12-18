import type { CommandReport, NodesInterpreters, Task } from "@evmcrispr/sdk";
import { coerceBoolean, ErrorException, Num, words } from "@evmcrispr/sdk";

import {
  getSmartCompileContext,
  isRuntimeValue,
  positiveRuntimeAmount,
  type RuntimeValue,
  type SmartAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "..";
import { WRAPPED_NATIVE } from "../addresses";
import { buildRoute, findRoute, quoteRoute } from "../route/build";
import type { SwapRoute } from "../route/search";
import { resolveVia } from "../route/via";
import { selectSources } from "../sources";
import { applySlippageDown, applySlippageUp, pctToBps } from "./amounts";
import { buildApprovalActions } from "./approval";
import { resolveDeadline } from "./deadline";
import { sameAddress } from "./tokens";

const DEFAULT_SLIPPAGE_PCT = 0.5;

export interface SwapOpts {
  min?: unknown;
  max?: unknown;
  slippage?: unknown;
  only?: unknown;
  via?: unknown;
  to?: Address | RuntimeValue;
  deadline?: unknown;
  "no-approve"?: unknown;
}

/** `--only` as source names. */
export function onlyNames(only: unknown): string[] | undefined {
  if (only === undefined) return undefined;
  const names = Array.isArray(only) ? only : [only];
  if (!names.length || names.some((n) => typeof n !== "string"))
    throw new ErrorException(
      "--only takes an array of source names, like [uniswap sushiswap]",
    );
  return names as string[];
}

/** swap and swap-to: an exact input sold, or an exact output bought. */
export async function runSwap(
  module: Swaps,
  {
    kind,
    amount: rawAmount,
    tokenIn,
    tokenOut,
  }: {
    kind: "exactIn" | "exactOut";
    amount: unknown;
    tokenIn: Address;
    tokenOut: Address;
  },
  opts: SwapOpts,
  interpreters: NodesInterpreters,
  report: CommandReport,
): Promise<Task> {
  const exactIn = kind === "exactIn";
  if (sameAddress(tokenIn, tokenOut))
    throw new ErrorException("<tokenIn> and <tokenOut> are the same token");
  const chainId = await module.getChainId();
  const wrapped = WRAPPED_NATIVE[chainId];
  if (tokenIn === zeroAddress && sameAddress(tokenOut, wrapped))
    throw new ErrorException(
      "wrapping the native token is not a swap; use swaps:wrap",
    );
  if (sameAddress(tokenIn, wrapped) && tokenOut === zeroAddress)
    throw new ErrorException(
      "unwrapping the native token is not a swap; use swaps:unwrap",
    );

  const amountName = exactIn ? "<amount>" : "<amountOut>";
  const amount: SmartAmount = isRuntimeValue(rawAmount)
    ? positiveRuntimeAmount(module, rawAmount)
    : Num(rawAmount as never).toBigInt();
  if (!isRuntimeValue(amount) && amount <= 0n)
    throw new ErrorException(`${amountName} must be greater than zero`);

  const only = onlyNames(opts.only);
  if (only && opts.via !== undefined)
    throw new ErrorException(
      "--via gives the route, so --only has nothing to pick from: pass one of them",
    );
  if (only) selectSources(chainId, only);

  const owner = await module.getSender();
  const recipient = opts.to ?? owner;
  const boundName = exactIn ? "min" : "max";
  const bound = exactIn ? opts.min : opts.max;
  const slippageBps = pctToBps(
    opts.slippage !== undefined
      ? Num(opts.slippage as never).toNumber()
      : DEFAULT_SLIPPAGE_PCT,
  );

  let route: SwapRoute | undefined =
    opts.via === undefined
      ? undefined
      : await resolveVia(module, chainId, tokenIn, tokenOut, opts.via);

  let limit: SmartAmount;
  if (bound !== undefined) {
    limit = isRuntimeValue(bound) ? bound : Num(bound as never).toBigInt();
    if (isRuntimeValue(limit))
      limit = await interpreters.batchContext!.smartState!.snapshot(
        getSmartCompileContext(module)!,
        limit,
      );
    if (!route) {
      if (isRuntimeValue(amount))
        throw new ErrorException(
          `the route is searched when the script is built: an amount known only when it runs needs --via with the pools to swap through, and --${boundName}`,
        );
      route = (
        await findRoute(
          module,
          { chainId, tokenIn, tokenOut, amount, kind },
          only,
        )
      ).route;
    }
  } else {
    if (isRuntimeValue(amount) || interpreters.batchContext?.hasActions)
      throw new ErrorException(
        `the quote backing --slippage runs at batch-build time and cannot observe earlier actions in the same ${interpreters.batchContext?.name ?? "smart batch"}; pass an explicit --${boundName} bound instead`,
      );
    const req = { chainId, tokenIn, tokenOut, amount, kind };
    const quote = route
      ? await quoteRoute(module, route, req)
      : await findRoute(module, req, only);
    route = quote.route;
    limit = exactIn
      ? applySlippageDown(quote.amountOut, slippageBps)
      : applySlippageUp(quote.amountIn, slippageBps);
  }

  const skipApproval =
    opts["no-approve"] !== undefined && coerceBoolean(opts["no-approve"]);
  const plan = buildRoute(module, route, {
    chainId,
    tokenIn,
    tokenOut,
    amount,
    kind,
    from: owner,
    limit,
    recipient,
    deadline: await resolveDeadline(module, opts),
    skipApproval,
  });

  const approvals =
    tokenIn !== zeroAddress && !skipApproval && plan.approvalTarget
      ? await buildApprovalActions(
          module,
          tokenIn,
          owner,
          plan.approvalTarget,
          plan.approvalAmount ?? (exactIn ? amount : limit),
        )
      : [];
  const sold = words.amount(tokenIn, exactIn ? amount : undefined);
  const bought = words.amount(tokenOut, exactIn ? undefined : amount);
  return report
    .task(words`Swap ${sold} → ${bought}`)
    .send("swap", [...approvals, ...plan.actions], { noun: "swap" });
}
