import type { Action, NodesInterpreters, Report, Stage } from "@evmcrispr/sdk";
import type { RuntimeValue, SmartAmount } from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import type Bridges from "..";
import type { SourceTx } from "../utils/receipts";

/**
 * How an adapter derives its quotes and calldata:
 * - "onchain": purely from chain state — deterministic under sim:fork.
 * - "api": needs an HTTP service; must provide a deterministic fallback
 *   (or be rejected) while a sim fork is active.
 */
export type BridgeKind = "onchain" | "api";

export interface BridgeRequest {
  srcChainId: number;
  dstChainId: number;
  /** zeroAddress means the native token. */
  token: Address;
  /** Base units of `token` on the source chain. */
  amount: bigint;
  from: Address;
  recipient: Address;
}

export interface SmartBridgeRequest
  extends Omit<BridgeRequest, "amount" | "recipient"> {
  amount: SmartAmount;
  recipient: Address | RuntimeValue;
}

export interface BridgeFeeQuote {
  /** Fee deducted from the bridged amount, in base units of `token`. */
  tokenFee: bigint;
  /** Fee paid as msg.value on the source tx (LZ/CCIP messaging fee,
   *  Arbitrum retryable funding), in wei. */
  nativeFee: bigint;
  /** Expected amount received on the destination, in destination base units. */
  amountOut: bigint;
  /** Opaque adapter route data threaded into buildBridge. */
  route?: unknown;
}

export interface BridgePlan {
  /** ERC-20 spender the auto-approve logic must fund. Undefined when the
   *  token is native or no approval is needed. */
  approvalTarget?: Address;
  /** Amount the approval must cover; defaults to the bridged amount. */
  approvalAmount?: SmartAmount;
  /** ERC-20 to approve, when it isn't the bridged token itself — an OFT
   *  adapter, for instance, escrows the underlying token. */
  approvalToken?: Address;
  actions: Action[];
}

/**
 * Where a transfer stands, in the terms the bridges' own apps use:
 * - `pending`: on its way, nothing to do yet;
 * - `claimable`: `bridges:claim` can take the next step now;
 * - `done`: arrived;
 * - `failed`: it reached the destination but did not execute, and needs a
 *   manual retry there (a LayerZero or CCIP message);
 * - `refunded`: it will not arrive; the funds go back to the sender on the
 *   source chain (an Across deposit nobody filled in time);
 * - `unknown`: its state could not be read.
 */
export type BridgeTransferStatus =
  | "pending"
  | "claimable"
  | "done"
  | "failed"
  | "refunded"
  | "unknown";

/** What is known of a transfer besides its transaction. */
export interface SentTransfer {
  dstChainId: number;
  /** What was sent: "100 USDC". */
  amount?: string;
  /** An amount of the same token, in words. */
  format?(amount: bigint): string;
}

/** Where a transfer stands, for its task: its steps are those after the send
 *  on the source chain. */
export type TransferStage = Omit<Stage<never>, "eta"> & {
  over: number;
  eta?: Exclude<Stage["eta"], number>;
};

/** The next destination-chain step of a transfer. */
export interface ClaimPlan {
  actions: Action[];
  step: {
    does: "receive it" | "redeem its ticket" | "finalize it" | "prove it";
    noun: "claim" | "redeem" | "finalization" | "proof";
  };
  /** Steps of the transfer already over, its send included. */
  before: number;
  /** What is claimed: "2.5 ETH". */
  amount?: string;
}

/**
 * Sim auto-relay descriptor — structurally identical to the sim module's
 * RelayHandler (modules/sim/src/lib/relay.ts); kept duck-typed so neither
 * package depends on the other.
 */
export interface BridgeRelayHandler {
  id: string;
  /** What a simulation calls it: "CCTP". */
  name: string;
  sourceEvents(srcChainId: number): { topic: Hex; address?: Address }[];
  parse(
    log: { address: Address; topics: Hex[]; data: Hex },
    ctx: { srcChainId: number; txLogs: { topics: Hex[]; data: Hex }[] },
  ): Promise<{ dstChainId: number; note?: string } | null>;
  buildDelivery(
    module: any,
    log: { address: Address; topics: Hex[]; data: Hex },
    ctx: {
      srcChainId: number;
      dstChainId: number;
      txLogs: { address: Address; topics: Hex[]; data: Hex }[];
      report: Report;
    },
  ): Promise<Action[]>;
}

/** What an adapter builds a transfer with, besides the request. */
export interface BuildContext {
  interpreters: NodesInterpreters;
  opts: Record<string, unknown>;
  report: Report;
}

export interface BridgeAdapter {
  /** Canonical display name, e.g. "CCTPv2". */
  name: string;
  /** The name a box gives it, when shorter: "CCTP". */
  label?: string;
  kind: BridgeKind;
  /** Static lane check (sync so completions can use it). With `token`,
   *  also checks the token is bridgeable on this lane. */
  supports(srcChainId: number, dstChainId: number, token?: Address): boolean;
  /** True when the destination leg needs an explicit `bridges:claim`. */
  requiresClaim(srcChainId: number, dstChainId: number): boolean;
  quote(
    module: Bridges,
    req: BridgeRequest,
    report: Report,
  ): Promise<BridgeFeeQuote>;
  buildSmartBridge?(
    module: Bridges,
    req: SmartBridgeRequest,
    ctx: BuildContext,
  ): Promise<BridgePlan>;
  buildBridge(
    module: Bridges,
    req: BridgeRequest & { quote?: BridgeFeeQuote },
    ctx: BuildContext,
  ): Promise<BridgePlan>;
  /** Destination-chain claim actions for a source tx. Adapters without a
   *  claim step throw with guidance. */
  buildClaim?(
    module: Bridges,
    src: SourceTx,
    dstChainId: number,
  ): Promise<ClaimPlan>;
  status(module: Bridges, src: SourceTx): Promise<BridgeTransferStatus>;
  /** Steps a transfer has after its send on the source chain. */
  stepsAfterSend(srcChainId: number, dstChainId: number): number;
  /** Where a transfer stands, in the words of its box. Throws when that
   *  could not be read. */
  stage(
    module: Bridges,
    src: SourceTx,
    sent: SentTransfer,
  ): Promise<TransferStage>;
  /** Sim auto-relay hooks; absent ⇒ sim cannot relay this adapter. */
  relayHandler?: BridgeRelayHandler;
}
