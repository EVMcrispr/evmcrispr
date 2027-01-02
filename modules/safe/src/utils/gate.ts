import type { Report } from "@evmcrispr/sdk";
import type { Address } from "viem";
import type Safe from "..";
import { approvedResolver } from "./approved";
import {
  type AllowOpts,
  assessCompeting,
  enforceFindings,
  type SafeFinding,
} from "./assess";
import type { PendingSafe } from "./pending";
import { logSafeSignable } from "./sign";
import { reviewSafeSignable, type SafeSignable } from "./signables";
import { competingTransactions } from "./txService";

export type SafeReview = Awaited<ReturnType<typeof reviewSafeSignable>>;

/**
 * Review a Safe transaction or Safe message before signing, approving or
 * executing it: print its hashes and findings, and refuse while a blocking
 * finding is not lifted by its --allow-* flag. `enforce` decides from the
 * review whether this command is the one that must answer for it (by
 * default always); otherwise only notices are printed. `competing` asks the
 * Safe Transaction Service for rival transactions at the same nonce.
 */
export async function gateSignable(
  module: Safe,
  signable: SafeSignable,
  allow: AllowOpts,
  commandName: string,
  {
    report,
    competing = false,
    executor,
    enforce = true,
    pending,
  }: {
    /** Shows what a message says before it is signed. */
    report: Report;
    competing?: boolean;
    executor?: Address;
    /** What earlier commands collected for the Safe and have not sent. */
    pending?: PendingSafe;
    enforce?: boolean | ((report: SafeReview) => boolean | Promise<boolean>);
  },
): Promise<SafeReview & { findings: SafeFinding[]; enforced: boolean }> {
  const review = await reviewSafeSignable(
    signable,
    await module.getClient(),
    {},
    executor,
    pending,
    {
      resolveApproved: approvedResolver(module),
      // A safe:confirm-onchain of this run was reviewed where it stands,
      // with its own --allow-* options: the command around it does not ask
      // for them again.
      reviewed: (safe, hash) => !!module.approvedItem(safe, hash),
    },
  );
  const enforced =
    typeof enforce === "function" ? await enforce(review) : enforce;
  const findings = [...review.findings];
  if (competing && signable.kind === "transaction")
    findings.push(
      ...assessCompeting(
        signable.safe,
        signable.tx,
        await competingTransactions(
          module,
          signable.chainId,
          signable.safe,
          signable.tx.nonce,
          signable.safeTxHash,
        ),
      ),
    );
  logSafeSignable(report, signable);
  if (enforced) enforceFindings(findings, allow, commandName);
  return { ...review, findings, enforced };
}

/** Whether the executor's own approval is one of the signatures an execution
 *  relies on: then executing is what authorizes it. */
export const executorCompletes = (report: SafeReview): boolean =>
  report.executorSigned;
