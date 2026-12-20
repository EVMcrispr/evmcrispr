import type {
  FeeFields,
  ModuleAction,
  ModuleActionSimCtx,
} from "@evmcrispr/sdk";
import type { SmartBatchPlan } from "@evmcrispr/sdk/onchain";
import type {
  Erc8286Profile,
  Erc8286Selection,
} from "@evmcrispr/sdk/onchain/compiler";
import type { ProofFrameHost, ProofFrameRequest } from "@evmcrispr/viem-frames";
import type { Address, Hex, PublicClient } from "viem";
import type { MigrationBranch } from "./migration-plan";

/**
 * One frame of an EIP-8141 frame transaction, as `frames:tx` lays it out.
 */
export interface FrameSpec {
  /** `postTx`: a POST_TX frame (`post-verify`), on networks that run them. */
  mode: "verify" | "sender" | "default" | "postTx";
  /** What a verify frame approves. */
  approve?: "execution" | "payment" | "both";
  /** ATOMIC_BATCH_FLAG: this frame and the next run atomically. */
  atomic?: boolean;
  /** `null` means the transaction's sender. */
  target: Address | null;
  data: `0x${string}`;
  value: bigint;
  /** limits.execution */
  gas?: bigint;
  /** limits.state */
  stateGas?: bigint;
  /** Source line of a post-verify check or proof account call. */
  line?: number;
}

/** How a failed post-verify frame is named: by its check's line. */
export function postVerifyCheckName(
  frames: FrameSpec[],
  index: number,
): string {
  const line = frames[index]?.line;
  return line === undefined
    ? `post-verify frame ${index + 1}`
    : `the check on line ${line}`;
}

/** What `frames:tx` hands the module to send: the frames, the mempool,
 *  and the account they are sent from when it is a FrameAccount. */
export interface FrameActionData {
  frames: FrameSpec[];
  mempool: "alt" | "canonical";
  /** Set when the sender is a FrameAccount the `owner` wallet signs for. */
  account?: { kind: "frame-account"; owner: Address };
  /** The fees `frames:tx` was given; without them the node's are used. */
  fees?: FeeFields;
}

/** The frames module's `frame` action. */
export type FrameModuleAction = ModuleAction<FrameActionData>;

/** Cloneable intent only. The host that can authorize it never travels with it. */
export interface ProofIntent {
  body: FrameSpec[];
  plans: { start: number; plan: SmartBatchPlan }[];
  validator?: Address;
  fees: ProofFrameRequest["fees"];
  verifyGas: bigint;
}

export interface ProofActionData extends ProofIntent {
  selection: Erc8286Selection;
  lifecycle?: {
    kind: "install" | "uninstall";
    validator: Address;
    scheme: "leanSPHINCS" | "secp256k1";
    signer: Hex;
  };
  nonce: bigint;
  network: string;
}

export interface FrameAccountReads {
  deployment: ProofFrameHost["deployment"];
  /** The sole RPC used for deployment, account, executor and nonce checks. */
  rpc: PublicClient;
  profiles: readonly Erc8286Profile[];
  /** A host-only identity check, supplied by leanSphincsProvider. */
  leanSphincsPublicKey?: () => Hex;
}

/** Retain the header observed before external review and signing. */
export interface MigrationSnapshot {
  blockNumber: bigint;
  blockHash: Hex;
  timestamp: bigint;
  baseFee: bigint;
}

/** Dedicated host-only input. Each fork starts independently at blockNumber.
 * Its factory must create fresh contexts sharing only that fork's state. */
export interface FrameMigration extends MigrationSnapshot {
  batch: ProofActionData;
  rawTransactions: readonly Hex[];
  openFork(
    branch: MigrationBranch,
    blockNumber: bigint,
    signal?: AbortSignal,
  ): Promise<() => ModuleActionSimCtx>;
}

export interface FrameAccountHost
  extends FrameAccountReads,
    Omit<ProofFrameHost, "request" | "deployment"> {
  /** Omit to preview with impersonation. No signing callback runs in a fork. */
  simulation?: { rawTransaction: Hex };
  migration?: FrameMigration;
}
