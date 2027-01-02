import { isAddress } from "viem";
import { ErrorException } from "../errors";
import { isRuntimeValue, type Live } from "../onchain/smart-types";
import type { TransactionAction } from "../types";
import { unwrap } from "../utils/value";
import { nativeValue, wholeBytes } from "./encoders";
import { Num } from "./Num";
import type { OptDef } from "./schema";

export const transactionFeeOpts = [
  { name: "gas", type: "number", description: "Gas limit" },
  {
    name: "max-fee-per-gas",
    type: "number",
    description: "Max fee per gas (EIP-1559)",
  },
  {
    name: "max-priority-fee-per-gas",
    type: "number",
    description: "Max priority fee per gas (EIP-1559)",
  },
] as const satisfies OptDef[];

/** A smart batch supplies a live amount itself. An omitted amount stays omitted. */
export function transactionValue(value: unknown): bigint | Live | undefined {
  return value === undefined || isRuntimeValue(value)
    ? value
    : nativeValue(value);
}

/** The wallet client and the run's CREATE reservations both store a
 * nonce as a JS number. They must agree on every digit. */
export function checkedNonce(value: bigint | number): number {
  const nonce = Number(value);
  if (!Number.isSafeInteger(nonce) || nonce < 0)
    throw new ErrorException(
      "Transaction nonce must be a nonnegative safe integer",
    );
  return nonce;
}

function unsignedOption(name: string, value: unknown): bigint {
  const number = Num(value);
  if (!number.isInteger() || number.num < 0n || number.num >> 256n)
    throw new ErrorException(
      `--${name} must be a whole number that fits uint256`,
    );
  return number.num;
}

/** A host can receive actions assembled directly by a module or another
 * process, without the checks that ran on EVML arguments. */
export function assertTransactionFields(action: TransactionAction): void {
  for (const [name, address] of [
    ["target", action.to],
    ["sender", action.from],
  ] as const)
    if (
      address !== undefined &&
      (typeof address !== "string" || !isAddress(address, { strict: false }))
    )
      throw new ErrorException(`Invalid transaction ${name} address`);
  if (
    action.operation !== undefined &&
    action.operation !== 0 &&
    action.operation !== 1
  )
    throw new ErrorException("Invalid transaction operation");
  if (action.data !== undefined) wholeBytes(action.data);
  if (action.nonce !== undefined && checkedNonce(action.nonce) !== action.nonce)
    throw new ErrorException("Invalid transaction nonce");
  for (const key of [
    "value",
    "gas",
    "fallbackGas",
    "maxFeePerGas",
    "maxPriorityFeePerGas",
  ] as const) {
    const n = action[key];
    if (n !== undefined && (typeof n !== "bigint" || n < 0n || n >> 256n))
      throw new ErrorException(`Transaction ${key} must fit uint256`);
  }
  checkFees(action);
}

function checkFees(action: TransactionAction): void {
  if (
    action.maxFeePerGas !== undefined &&
    action.maxPriorityFeePerGas !== undefined &&
    action.maxPriorityFeePerGas > action.maxFeePerGas
  )
    throw new ErrorException(
      "--max-priority-fee-per-gas cannot exceed --max-fee-per-gas",
    );
}

/** Keep the action object: encodeAction associates it with the original call. */
export function applyTransactionOptions(
  action: TransactionAction,
  opts: Record<string, any>,
): void {
  if (opts.from) action.from = unwrap(opts.from);
  if (opts.gas !== undefined) action.gas = unsignedOption("gas", opts.gas);
  if (opts["max-fee-per-gas"] !== undefined)
    action.maxFeePerGas = unsignedOption(
      "max-fee-per-gas",
      opts["max-fee-per-gas"],
    );
  if (opts["max-priority-fee-per-gas"] !== undefined)
    action.maxPriorityFeePerGas = unsignedOption(
      "max-priority-fee-per-gas",
      opts["max-priority-fee-per-gas"],
    );
  checkFees(action);
  if (opts.nonce !== undefined)
    action.nonce = checkedNonce(unsignedOption("nonce", opts.nonce));
}
