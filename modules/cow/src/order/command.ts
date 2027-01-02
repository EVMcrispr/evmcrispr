import type {
  CommandReport,
  NodesInterpreters,
  Task,
  TaskReference,
} from "@evmcrispr/sdk";
import {
  applySlippageDown,
  applySlippageUp,
  chainLabel,
  defaultDeadline,
  ErrorException,
  Num,
  pctToBps,
  sameAddress,
} from "@evmcrispr/sdk";
import type { AllowanceChoice } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import type Cow from "..";
import { isNative, wrappedNative } from "../utils/wrap";
import {
  checkDeadline,
  checkOrderAmount,
  placeEthFlowOrder,
  placeOrder,
  quoteOrder,
  supportsChain,
  toValidTo,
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
  slippage?: Num;
  recipient?: Address;
  deadline?: unknown;
  allowance: AllowanceChoice;
  /** The script goes on once it is filled. */
  waits: boolean;
}

/** Place the order the command describes, with its approval first. */
export async function orderCommand(
  module: Cow,
  interpreters: NodesInterpreters,
  report: CommandReport,
  args: OrderArgs,
  output: (name: "order", order: TaskReference) => void,
): Promise<Task> {
  const { kind, amount, tokenIn, tokenOut } = args;
  if (sameAddress(tokenIn, tokenOut)) {
    throw new ErrorException("<tokenIn> and <tokenOut> are the same token");
  }
  checkOrderAmount(amount, "<amount>");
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
  const deadline =
    args.deadline === undefined
      ? await defaultDeadline(module)
      : Num(args.deadline).toBigInt();
  if (args.deadline !== undefined)
    await checkDeadline(module, toValidTo(deadline));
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
  checkOrderAmount(limit, kind === "exactIn" ? "--min" : "--max");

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
    allowance: args.allowance,
    waits: args.waits,
  };
  return native
    ? placeEthFlowOrder(module, request, report, output)
    : placeOrder(module, request, interpreters, report, output);
}
