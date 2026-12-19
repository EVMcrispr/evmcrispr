import type { Action, Module } from "@evmcrispr/sdk";
import { approvalsFor } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import type { LendingPlan } from "../adapters/types";

/** The plan's calls, after the approval it asks for. */
export async function withApproval(
  module: Module,
  plan: LendingPlan,
  token: Address,
  owner: Address,
  opts: Record<string, any>,
): Promise<Action[]> {
  if (plan.approvalAmount === undefined) return plan.actions;
  const approvals = await approvalsFor(
    module,
    { token, owner, spender: plan.approvalTarget, amount: plan.approvalAmount },
    opts,
  );
  return [...approvals, ...plan.actions];
}
