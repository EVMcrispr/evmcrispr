import type { ActionOutcome } from "@evmcrispr/sdk";
import { outsideText, RevertError } from "@evmcrispr/sdk";

const MAX_DEPTH = 8;

/** A contract, a wallet or an RPC wrote it, and entries say it. */
const reasonOf = (err: unknown) =>
  outsideText(err instanceof Error ? err.message : String(err), 500);

/** Walks the cause chain: names survive the worker boundary
 *  (see worker/protocol.ts serializeError), classes may not. */
export function classifyError(err: unknown): ActionOutcome {
  let level: unknown = err;
  for (let depth = 0; level && depth < MAX_DEPTH; depth++) {
    const { name, code } = level as { name?: string; code?: number };
    if (name === "UserRejectedRequestError" || code === 4001)
      return { kind: "rejected", reason: "Rejected in wallet" };
    if (name === "TransactionReplacedError")
      return { kind: "replaced", reason: reasonOf(level) };
    if (level instanceof RevertError || name === "RevertError")
      return { kind: "reverted", reason: reasonOf(level) };
    level = (level as { cause?: unknown }).cause;
  }
  return { kind: "failed", reason: reasonOf(err) };
}
