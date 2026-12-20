import type { Action, Stage } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import type { OsxAction } from "../utils/osxActions";

/** Options collected by `propose` and handed to the adapter. */
export interface ProposeOpts {
  /** Proposal metadata bytes (conventionally an IPFS URI). */
  metadata: Hex;
  allowFailureMap: bigint;
  /** Start date (unix seconds); 0 = now. */
  start: bigint;
  /** End date (unix seconds); 0 = start + minimum duration. */
  end: bigint;
  /** Creation-time vote (TokenVoting): 0 None, 1 Abstain, 2 Yes, 3 No. */
  vote?: number;
  /** Approve on creation (Multisig). */
  approve?: boolean;
  /** Try (early) execution when the proposal passes within the same call. */
  tryExecution?: boolean;
}

/** Where a proposal stands, for the box of the command that created it. */
export type ProposalReader = (
  client: PublicClient,
  plugin: Address,
  proposalId: bigint,
) => Promise<Stage>;

/** Encodes proposal-lifecycle calls for one governance plugin type. */
export interface GovernanceAdapter {
  id: string;
  /** Plugin repo subdomains handled by this adapter. */
  repoSubdomains: string[];
  buildCreateProposal(
    plugin: Address,
    actions: OsxAction[],
    opts: ProposeOpts,
  ): Action[];
  /** Absent for a plugin whose proposals are not followed. */
  readProposal?: ProposalReader;
  /** Its proposals execute in the call that creates them. */
  immediate?: boolean;
  buildVote?(
    plugin: Address,
    proposalId: bigint | import("@evmcrispr/sdk/onchain").RuntimeValue,
    option: number,
    tryEarlyExecution: boolean | import("@evmcrispr/sdk/onchain").RuntimeValue,
  ): Action[];
  buildApprove?(
    plugin: Address,
    proposalId: bigint | import("@evmcrispr/sdk/onchain").RuntimeValue,
    tryExecution: boolean | import("@evmcrispr/sdk/onchain").RuntimeValue,
  ): Action[];
  buildExecute?(
    plugin: Address,
    proposalId: bigint | import("@evmcrispr/sdk/onchain").RuntimeValue,
  ): Action[];
}

export const VOTE_OPTIONS: Record<string, number> = {
  none: 0,
  abstain: 1,
  yes: 2,
  no: 3,
};
