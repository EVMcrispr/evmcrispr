import { isAddressEqual, type PublicClient } from "viem";
import { ErrorException } from "../errors";
import type { TransactionAction } from "../types";
import { describeRevertData, extractRevertData } from "../utils/error-capture";
import type { Num } from "../utils/Num";
import { CORE_ADDRESS } from "./addresses";
import { failedAssertion } from "./core";
import { encodeAssertParam, type InputParam } from "./erc8211";

/** assertParam returns no bytes. A call to an empty address would
 * otherwise look exactly like a successful assertion. */
export async function requireAssertionsCore(client: PublicClient) {
  const code = await client.getCode({ address: CORE_ADDRESS });
  if (!code || code === "0x")
    throw new ErrorException(
      `Assertions core is not deployed at ${CORE_ADDRESS}`,
    );
}

/** Standalone assertions are calls, including on a simulation fork. */
export async function checkReadOnlyAssertion(
  publicClient: PublicClient,
  action: TransactionAction,
): Promise<void> {
  if (!action.to) {
    throw new Error("Read-only assertion action is missing a target address");
  }
  if (isAddressEqual(action.to, CORE_ADDRESS))
    await requireAssertionsCore(publicClient);
  try {
    await publicClient.call({
      to: action.to,
      data: action.data,
      ...(action.from ? { account: action.from } : {}),
      ...(action.value !== undefined ? { value: action.value } : {}),
    });
  } catch (err: any) {
    const data = extractRevertData(err);
    const said = failedAssertion(data);
    const reason =
      // The reason the script gave it, or what a value it reads
      // reverted with.
      (said && action.failure) ??
      said ??
      describeRevertData(data) ??
      err?.shortMessage ??
      err?.details ??
      err?.message ??
      String(err);
    throw new Error(`Assertion failed: ${reason || "it does not hold"}`, {
      cause: err,
    });
  }
}

/**
 * Encode an `assertParam(param[, message])` action against the assertions
 * core, flagged `readOnly` so it runs as an `eth_call` check when executed
 * standalone, but as a real atomic call when included in a batch.
 */
export function assertParamAction(
  param: InputParam,
  message = "",
): TransactionAction {
  return {
    to: CORE_ADDRESS,
    data: encodeAssertParam(param, message),
    readOnly: true,
  };
}

/**
 * The value side of an on-chain comparison is always an integer word, so a
 * fractional bound has an EXACT integer equivalent: round it the way the
 * predicate points and the predicate is unchanged. `x >= 0.5` is exactly
 * `x >= 1`; `x <= 1.9` is exactly `x <= 1`. Equality has no such form.
 *
 * Rate literals make this everyday rather than exotic: `1000e18/mo` is the
 * rational 10^21/2592000, so `>= 1000e18/mo` means `>= 385802469135803`,
 * one wei/second above the floor.
 */
export function boundRounding(
  fragment: string,
  boundOnLeft = false,
): "ceil" | "floor" | "exact" {
  if (fragment === "Ge" || fragment === "Lt")
    return boundOnLeft ? "floor" : "ceil";
  if (fragment === "Gt" || fragment === "Le")
    return boundOnLeft ? "ceil" : "floor";
  return "exact";
}

/**
 * The integer word a comparison bound resolves to. Whole numbers pass
 * through; fractions round in the predicate-preserving direction, and the
 * comparisons that have no such form say so instead of truncating.
 */
export function boundWord(
  value: Num,
  fragment: string,
  /** What the user actually wrote, when `value` has already been scaled up
   *  to meet the live side — otherwise an error would quote 5e25 at
   *  someone who typed 0.05. */
  display: Num = value,
): bigint {
  if (value.isInteger()) return value.toBigInt();
  const mode = boundRounding(fragment);
  if (mode === "ceil") return value.ceilBigInt();
  if (mode === "floor") return value.floorBigInt();
  if (fragment === "Eq") {
    throw new ErrorException(
      `no whole number equals ${display} — this assertion could never hold. Bound it with >= and <=, or scale both sides to base units.`,
    );
  }
  if (fragment === "Ne") {
    throw new ErrorException(
      `every whole number differs from ${display} — this assertion always holds. Bound it with >= and <=, or scale both sides to base units.`,
    );
  }
  throw new ErrorException(
    `@near! needs a whole number to compare with, got ${display} — round it and widen the delta, or bound the value with >= and <=`,
  );
}

/** A tolerance is counted in base units, so a fraction is a mistake rather
 *  than something to round. */
export function wholeDelta(value: Num, display: Num = value): bigint {
  if (!value.isInteger()) {
    throw new ErrorException(
      `the delta must be a whole number of base units, got ${display}`,
    );
  }
  return value.toBigInt();
}

/** Map a DSL comparison operator to its assertions-core name fragment. */
const OPERATIONS: Record<string, string> = {
  "==": "Eq",
  "!=": "Ne",
  ">": "Gt",
  "<": "Lt",
  ">=": "Ge",
  "<=": "Le",
  "~=": "ApproxEq",
};

/**
 * Translate an operator token into its contract name fragment (e.g. `>=` ->
 * `Ge`), validating it is one of `allowed`.
 */
export function operatorFragment(op: string, allowed: string[]): string {
  const fragment = OPERATIONS[op];
  if (!fragment) {
    throw new ErrorException(
      `unknown comparison operator "${op}". Use one of ${Object.keys(
        OPERATIONS,
      ).join(", ")}`,
    );
  }
  if (!allowed.includes(fragment)) {
    throw new ErrorException(
      `operator "${op}" is not supported here. Allowed operators: ${allowed
        .map((f) => operatorToken(f))
        .join(", ")}`,
    );
  }
  return fragment;
}

function operatorToken(fragment: string): string {
  const entry = Object.entries(OPERATIONS).find(([, f]) => f === fragment);
  return entry ? entry[0] : fragment;
}
