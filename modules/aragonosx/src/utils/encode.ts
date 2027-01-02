import {
  ErrorException,
  encodeAction,
  Num,
  type TransactionAction,
} from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type { Abi, Address } from "viem";

/**
 * Build a transaction action from a parsed ABI. Unlike the SDK's
 * `encodeAction`, this supports tuple parameters (Action[] structs, PSP
 * params), which OSx calls are full of.
 */
export function abiAction(
  to: Address,
  abi: Abi,
  functionName: string,
  args: readonly unknown[],
  value?: bigint,
): TransactionAction {
  return encodeAction(to, functionName, [...args], { abi, value });
}

/** An identifier, time or mask must be exact, even below the precision
 * that fits in the printed form of a Num. */
export function unsigned(value: unknown, name: string, bits = 256): bigint {
  const n = Num(value);
  if (!n.isInteger() || n.num < 0n || n.toBigInt() >= 1n << BigInt(bits))
    throw new ErrorException(`${name} must be a whole uint${bits}`);
  return n.toBigInt();
}

export function proposalNumber(value: unknown) {
  return isRuntimeValue(value) ? value : unsigned(value, "proposal id");
}

export function failureMap(value: unknown, count: number): bigint {
  const map = unsigned(value ?? 0n, "--allow-failure-map");
  if (map >> BigInt(count))
    throw new ErrorException(
      `--allow-failure-map selects a call outside the ${count} encoded calls`,
    );
  return map;
}

/** A failed optional call may leave no log in a successful execution. */
export function requiredCalls(
  calls: TransactionAction[],
  allowedFailures: bigint,
) {
  return calls.filter((_, index) => !(allowedFailures & (1n << BigInt(index))));
}
