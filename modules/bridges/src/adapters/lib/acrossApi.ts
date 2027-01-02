import { ErrorException, fetchJson, WebRequestError } from "@evmcrispr/sdk";
import { type Address, isAddress, zeroAddress } from "viem";
import { ACROSS_API, ACROSS_SPOKE_POOL } from "../../addresses";

/** Client for Across's app API (suggested fees + deposit status). */

export interface AcrossFeeResponse {
  totalRelayFee: { pct: string; total: string };
  timestamp: string;
  fillDeadline?: string;
  exclusiveRelayer?: Address;
  exclusivityDeadline?: string | number;
  outputToken?: Address;
  outputAmount?: string;
  isAmountTooLow?: boolean;
  spokePoolAddress?: Address;
}

function invalid(field: string): never {
  throw new ErrorException(`Across quote has an invalid ${field}`);
}

// Token amounts arrive as decimal strings. JSON numbers may already
// have lost precision by the time fetchJson returns.
function units(value: unknown, field: string) {
  if (typeof value !== "string" || !/^\d{1,78}$/.test(value)) invalid(field);
  return BigInt(value);
}

function seconds(value: unknown, field: string) {
  const n =
    typeof value === "number" && Number.isSafeInteger(value)
      ? BigInt(value)
      : units(value, field);
  if (n < 0n || n > 0xffffffffn) invalid(field);
  return n;
}

export async function fetchSuggestedFees(
  params: {
    inputToken: Address;
    outputToken: Address;
    originChainId: number;
    destinationChainId: number;
    amount: bigint;
    recipient?: Address;
  },
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({
    inputToken: params.inputToken,
    outputToken: params.outputToken,
    originChainId: String(params.originChainId),
    destinationChainId: String(params.destinationChainId),
    amount: params.amount.toString(),
    ...(params.recipient ? { recipient: params.recipient } : {}),
  });
  const fees = await fetchJson<AcrossFeeResponse>(
    `${ACROSS_API}/suggested-fees?${query}`,
    { service: "Across", signal },
  );
  if (fees?.isAmountTooLow) {
    throw new ErrorException(
      "Across rejected the deposit: amount is too low to cover relay fees",
    );
  }
  const tokenFee = units(fees?.totalRelayFee?.total, "relay fee");
  if (tokenFee >= params.amount) invalid("relay fee");
  // Only like-for-like routes with the same base units are supported.
  // Compute calldata from the requested token and the fee we check.
  const amountOut = params.amount - tokenFee;
  if (
    fees.outputAmount !== undefined &&
    units(fees.outputAmount, "output amount") !== amountOut
  )
    invalid("output amount");
  if (
    fees.outputToken !== undefined &&
    String(fees.outputToken).toLowerCase() !== params.outputToken.toLowerCase()
  )
    invalid("output token");
  if (
    fees.spokePoolAddress !== undefined &&
    String(fees.spokePoolAddress).toLowerCase() !==
      ACROSS_SPOKE_POOL[params.originChainId].toLowerCase()
  )
    invalid("spoke pool");
  const quoteTimestamp = seconds(fees.timestamp, "quote timestamp");
  const fillDeadline =
    fees.fillDeadline === undefined
      ? undefined
      : seconds(fees.fillDeadline, "fill deadline");
  const exclusiveRelayer =
    fees.exclusiveRelayer === undefined ? zeroAddress : fees.exclusiveRelayer;
  if (typeof exclusiveRelayer !== "string" || !isAddress(exclusiveRelayer))
    invalid("exclusive relayer");
  const exclusivityDeadline =
    fees.exclusivityDeadline === undefined
      ? 0n
      : seconds(fees.exclusivityDeadline, "exclusivity deadline");
  return {
    tokenFee,
    amountOut,
    quoteTimestamp,
    fillDeadline,
    exclusiveRelayer,
    exclusivityDeadline,
  };
}

export async function fetchDepositStatus(
  originChainId: number,
  depositId: bigint,
  signal?: AbortSignal,
): Promise<{
  status?: string;
  fillTx?: string;
  depositRefundTxHash?: string | null;
}> {
  const query = new URLSearchParams({
    originChainId: String(originChainId),
    depositId: depositId.toString(),
  });
  try {
    return await fetchJson(`${ACROSS_API}/deposit/status?${query}`, {
      service: "Across",
      signal,
    });
  } catch (err) {
    // Not listed yet.
    if (err instanceof WebRequestError && err.status === 404) return {};
    throw err;
  }
}
