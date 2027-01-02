import type { TransactionAction } from "@evmcrispr/core";
import {
  decodeLocalCall,
  getEncodedCall,
  lookupFunctionSignature,
  viemChainById,
} from "@evmcrispr/sdk";
import { type AbiFunction, formatEther, parseAbiItem } from "viem";

export interface DecodedArg {
  type: string;
  value: string;
}

export interface DecodedAction {
  to?: string;
  value: bigint;
  nativeValue?: string;
  chainId?: number;
  /** Human-readable signature, e.g. `deposit()` — present when the
   *  selector could be resolved and the calldata decoded. */
  signature?: string;
  functionName?: string;
  args?: DecodedArg[];
  /** Raw calldata, kept for the hex fallback view. */
  data?: `0x${string}`;
  isDeployment: boolean;
}

function stringifyArg(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return `[${value.map(stringifyArg).join(", ")}]`;
  if (typeof value === "object" && value !== null)
    return JSON.stringify(value, (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
  return String(value);
}

/** Prefer the ABI the action was encoded with. Only raw calldata needs
 * a best-effort selector lookup. */
export async function decodeAction(
  action: TransactionAction,
  chainId = action.chainId,
): Promise<DecodedAction> {
  const value = action.value ?? 0n;
  const base: DecodedAction = {
    to: action.to,
    value,
    nativeValue:
      value > 0n
        ? `${formatEther(value)} ${viemChainById(chainId)?.nativeCurrency.symbol ?? "native token"}`
        : undefined,
    chainId,
    data: action.data,
    isDeployment: action.to === undefined,
  };

  const data = action.data;
  if (base.isDeployment || !data || data.length < 10) return base;

  try {
    let abiItem = getEncodedCall(action)?.abi;
    if (!abiItem) {
      const signature =
        action.written ??
        (await lookupFunctionSignature(data.slice(0, 10).toLowerCase()));
      if (!signature) return base;
      abiItem = parseAbiItem(`function ${signature}`) as AbiFunction;
    }
    const { signature, args, inputs } = decodeLocalCall([abiItem], data, {
      exact: true,
    });
    return {
      ...base,
      signature,
      functionName: abiItem.name,
      args: args.map((value, i) => ({
        type: inputs[i]?.type ?? "unknown",
        value: stringifyArg(value),
      })),
    };
  } catch {
    // Signature lookup can return a colliding selector whose types don't
    // match this calldata — show the hex rather than a wrong decoding.
    return base;
  }
}
