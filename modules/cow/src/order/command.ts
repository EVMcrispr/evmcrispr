import type { Action, NodesInterpreters } from "@evmcrispr/sdk";
import { chainLabel, ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import type Cow from "..";
import { applySlippageDown, applySlippageUp, pctToBps } from "../utils/amounts";
import { buildApprovalActions } from "../utils/approval";
import { resolveDeadline } from "../utils/deadline";
import { sameAddress } from "../utils/tokens";
import { isNative, wrappedNative } from "../utils/wrap";
import {
  placeEthFlowOrder,
  placeOrder,
  quoteOrder,
  supportsChain,
} from "./place";

const DEFAULT_SLIPPAGE_PCT = 0.5;

/** What `cow:sell` and `cow:buy` read from their arguments. */
export interface OrderArgs {
  kind: "exactIn" | "exactOut";
  /** The exact side: sold (sell) or bought (buy), in base units. */
  amount: bigint;
  tokenIn: Address;
  tokenOut: Address;
  /** --min (sell) or --max (buy), in base units. */
  limit?: bigint;
  slippage?: number;
  recipient?: Address;
  deadline?: unknown;
  skipApproval: boolean;
}

/** Place the order the command describes, with its approval first. */
export async function orderCommand(
  module: Cow,
  interpreters: NodesInterpreters,
  args: OrderArgs,
): Promise<Action[]> {
  const { kind, amount, tokenIn, tokenOut } = args;
  if (sameAddress(tokenIn, tokenOut)) {
    throw new ErrorException("<tokenIn> and <tokenOut> are the same token");
  }
  if (amount <= 0n) {
    throw new ErrorException("<amount> must be greater than zero");
  }
  const chainId = await module.getChainId();
  if (!supportsChain(chainId)) {
    throw new ErrorException(`CoWSwap does not serve ${chainLabel(chainId)}`);
  }

  const owner = await module.getSender();
  const recipient = args.recipient ?? owner;
  // The native token is sold through CoW's EthFlow contract, from an
  // account or a contract alike; it pays for nothing it buys.
  const native = isNative(tokenIn);
  if (native && kind === "exactOut")
    throw new ErrorException(
      "cow:buy pays with an ERC-20: wrap the native token first with swaps:wrap",
    );
  const quoted = native ? wrappedNative(chainId) : tokenIn;
  let limit = args.limit;
  if (limit === undefined) {
    const bps = pctToBps(args.slippage ?? DEFAULT_SLIPPAGE_PCT);
    const quote = await quoteOrder(module, {
      chainId,
      tokenIn: quoted,
      tokenOut,
      amount,
      kind,
      from: owner,
    });
    limit =
      kind === "exactIn"
        ? applySlippageDown(quote.amountOut, bps)
        : applySlippageUp(quote.amountIn, bps);
  }
  const deadline = await resolveDeadline(module, args.deadline);

  const request = {
    chainId,
    tokenIn,
    tokenOut,
    amount,
    kind,
    from: owner,
    limit,
    recipient,
    deadline,
    deadlineGiven: args.deadline !== undefined,
    skipApproval: args.skipApproval,
  };
  const plan = native
    ? await placeEthFlowOrder(module, request, interpreters)
    : await placeOrder(module, request, interpreters);
  const actions: Action[] =
    args.skipApproval || !plan.approvalTarget
      ? []
      : await buildApprovalActions(
          module,
          tokenIn,
          owner,
          plan.approvalTarget,
          plan.approvalAmount ?? amount,
        );
  const result = [...actions, ...plan.actions];
  plan.follow(result);
  return result;
}
