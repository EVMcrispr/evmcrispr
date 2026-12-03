import type { Action } from "@evmcrispr/sdk";
import type { RuntimeValue, SmartAmount } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";

export interface QuoteRequest {
  chainId: number;
  /** zeroAddress means the chain's native token. */
  tokenIn: Address;
  tokenOut: Address;
  /** Base units of tokenIn (exactIn) or tokenOut (exactOut). */
  amount: bigint;
  kind: "exactIn" | "exactOut";
}

export interface SwapRequest extends Omit<QuoteRequest, "amount"> {
  amount: SmartAmount;
  from: Address;
  /** minOut (exactIn) / maxIn (exactOut), already slippage-adjusted. */
  limit: SmartAmount;
  recipient: Address | RuntimeValue;
  /** Unix timestamp. */
  deadline: SmartAmount;
  skipApproval?: boolean;
}

export interface SwapPlan {
  /** ERC-20 spender the auto-approve logic must fund. Undefined when
   *  tokenIn is native. */
  approvalTarget?: Address;
  /** Amount the approval must cover; defaults to the input amount/limit. */
  approvalAmount?: SmartAmount;
  /** Actions to run after any auto-approve action. */
  actions: Action[];
}
