import type { ModuleActionSimCtx } from "@evmcrispr/sdk";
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
  mode: "sender" | "default";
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
  /** Source line of a script call, when available. */
  line?: number;
}

/** Cloneable intent only. The host that can authorize it never travels with it. */
export interface ProofIntent {
  body: FrameSpec[];
  plans: { start: number; plan: SmartBatchPlan }[];
  validator?: Address;
  fees: ProofFrameRequest["fees"];
  verifyGas: bigint;
}

export interface ProofActionData extends ProofIntent {
  format?: "devnet0-local";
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
