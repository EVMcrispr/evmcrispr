import type { Action } from "@evmcrispr/sdk";
import type { Expression, ExpressionInput, Live } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import type Lending from "..";

/**
 * How an adapter produces its actions:
 * - "onchain": calldata and reads derive purely from chain state, so the
 *   adapter stays deterministic under sim:fork.
 * - "api": relies on an HTTP service; skipped by default adapter resolution
 *   while a sim fork is active.
 */
export type LendingAdapterKind = "onchain" | "api";

/** Keep the direct market lookup when the helper already knows its token.
 * The helper's address argument has been validated before this point. */
export function knownToken(token: Address | Expression): Address | undefined {
  if (typeof token === "string") return token;
  const e = token.expression;
  return e.kind === "known" ? (String(e.value) as Address) : undefined;
}

export type RateSide = "supply" | "borrow";

export interface LendingActionRequest {
  chainId: number;
  /** ERC-20 reserve token; never the native token. */
  token: Address;
  /** "max" only reaches buildWithdraw (full balance) and buildRepay
   *  (full debt). */
  amount: import("@evmcrispr/sdk/onchain").SmartAmount | "max";
  /** Connected account (msg.sender). */
  from: Address;
  /** Position owner; equals `from` unless --on-behalf-of. */
  onBehalfOf: Address | Live;
  /** Withdraw recipient; equals `from` unless --to. */
  to: Address | Live;
  /** A regular batch can change the supplied balance before a withdrawal. */
  batched?: boolean;
}

export interface LendingPlan {
  /** ERC-20 spender the auto-approve logic must fund (the pool). Undefined
   *  when the operation needs no allowance (withdraw, borrow...). */
  approvalTarget?: Address;
  /** Amount the approval must cover. */
  approvalAmount?: import("@evmcrispr/sdk/onchain").SmartAmount;
  /** Actions to run after any auto-approve action. */
  actions: Action[];
}

export interface LendingAdapter {
  /** Canonical display name, e.g. "AaveV3". */
  name: string;
  kind: LendingAdapterKind;
  /** Static address-book check (sync so completions can use it). */
  supports(chainId: number): boolean;

  buildSupply(module: Lending, req: LendingActionRequest): Promise<LendingPlan>;
  buildWithdraw(
    module: Lending,
    req: LendingActionRequest,
  ): Promise<LendingPlan>;
  buildBorrow(module: Lending, req: LendingActionRequest): Promise<LendingPlan>;
  buildRepay(module: Lending, req: LendingActionRequest): Promise<LendingPlan>;
  /** Optional: Compound v3 manages collateral automatically. */
  buildSetCollateral?(
    module: Lending,
    req: { chainId: number; token: Address | Live; enabled: boolean },
  ): Promise<LendingPlan>;
  /** Optional: not every protocol has e-mode (Compound v3 doesn't). */
  buildSetEmode?(
    module: Lending,
    req: {
      chainId: number;
      categoryId: number | import("@evmcrispr/sdk/onchain").Live;
    },
  ): Promise<LendingPlan>;

  /** Reads — optional so adapters without the concept (Compound v3 has no
   *  health factor) can omit them; helpers throw a clear error instead. */
  healthFactor?(
    module: Lending,
    chainId: number,
    account: ExpressionInput,
  ): Promise<Expression>;
  /** APY as a fraction (2.04% is 0.0204), with the decimals the protocol
   *  keeps its rates in. */
  apy?(
    module: Lending,
    chainId: number,
    token: Address | Expression,
    side: RateSide,
  ): Promise<Expression>;
  /** How much of a token can still be borrowed, in its base units, for both
   *  faces. */
  maxBorrowValue?(
    module: Lending,
    chainId: number,
    account: ExpressionInput,
    token: Address | Expression,
  ): Promise<Expression>;
  /** The same for a protocol that has it only off-chain. Comet prices
   *  collateral by walking every listed asset, and a loop has no composition
   *  at any node count. */
  maxBorrow?(
    module: Lending,
    chainId: number,
    account: Address,
    token: Address,
  ): Promise<bigint>;
  /** What an account owes of a token, in its base units. */
  debt?(
    module: Lending,
    chainId: number,
    account: ExpressionInput,
    token: Address | Expression,
  ): Promise<Expression>;
}
