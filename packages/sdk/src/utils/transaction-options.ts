import { isRuntimeValue, type RuntimeValue } from "../onchain/smart-types";
import type { TransactionAction } from "../types";
import { nativeValue } from "./encoders";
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
] satisfies OptDef[];

/** A smart batch supplies a live amount itself. An omitted amount stays omitted. */
export function transactionValue(
  value: unknown,
): bigint | RuntimeValue | undefined {
  return value === undefined || isRuntimeValue(value)
    ? value
    : nativeValue(value);
}

/** Keep the action object: encodeAction associates it with the original call. */
export function applyTransactionOptions(
  action: TransactionAction,
  opts: Record<string, any>,
): void {
  if (opts.from) action.from = opts.from;
  if (opts.gas !== undefined) action.gas = BigInt(opts.gas);
  if (opts["max-fee-per-gas"] !== undefined)
    action.maxFeePerGas = BigInt(opts["max-fee-per-gas"]);
  if (opts["max-priority-fee-per-gas"] !== undefined)
    action.maxPriorityFeePerGas = BigInt(opts["max-priority-fee-per-gas"]);
  if (opts.nonce !== undefined) action.nonce = Number(opts.nonce);
}
