import type { Address, Hex, PublicClient } from "viem";
import { encodeAbiParameters, encodeFunctionData, parseAbi } from "viem";
import { rethrowUnanswered } from "../errors";
import type { BatchedAction } from "../types/actions";
import { detectDelegation } from "./address-info";
import { assertCallOptions } from "./block";

/** ERC-7579 / ERC-7821 execution mode: a batch (call type 0x01) that
 *  reverts as a whole when one call reverts, with no extra data. */
export const BATCH_EXECUTION_MODE: Hex = `0x01${"00".repeat(31)}`;

const EXECUTION_ABI = parseAbi([
  "function supportsExecutionMode(bytes32 mode) view returns (bool)",
  "function execute(bytes32 mode, bytes executionData) payable",
]);

export interface BatchCall {
  to: Address;
  value?: bigint;
  data?: Hex;
}

/** Wallet batches and Safe Apps both have one sender and only a target,
 * data and value per call. Refuse fields either would silently discard. */
export function walletBatchCalls(action: BatchedAction): BatchCall[] {
  return action.actions.map((inner) => {
    if (inner.chainId !== undefined && inner.chainId !== action.chainId)
      throw new Error("Batch contains transactions for multiple chains");
    if (inner.plannedCall)
      throw new Error("uncompiled runtime call; use a smart batch");
    if (inner.operation === 1)
      throw new Error("delegatecall requires an explicit account adapter");
    if (inner.to === undefined)
      throw new Error(
        "Contract deployments (no target address) cannot be executed in a batch",
      );
    if (inner.from && inner.from.toLowerCase() !== action.from.toLowerCase())
      throw new Error("Transaction sender does not match the batch sender");
    assertCallOptions(inner, "wallet batch");
    return { to: inner.to, data: inner.data, value: BigInt(inner.value ?? 0n) };
  });
}

/**
 * The calldata of `execute(bytes32,bytes)` running `calls` as one batch:
 * ERC-7579's `Execution[]` layout, which ERC-7821's `Call[]` shares.
 */
export function encodeBatchExecute(calls: readonly BatchCall[]): Hex {
  const executionData = encodeAbiParameters(
    [
      {
        type: "tuple[]",
        components: [
          { name: "target", type: "address" },
          { name: "value", type: "uint256" },
          { name: "callData", type: "bytes" },
        ],
      },
    ],
    [
      calls.map((call) => ({
        target: call.to,
        value: call.value ?? 0n,
        callData: call.data ?? "0x",
      })),
    ],
  );
  return encodeFunctionData({
    abi: EXECUTION_ABI,
    functionName: "execute",
    args: [BATCH_EXECUTION_MODE, executionData],
  });
}

/**
 * How `account` runs `calls` in one transaction to itself, through the
 * contract it delegates to with EIP-7702; null when it has no delegation,
 * or its delegate does not say it runs batches.
 *
 * The delegate is asked, not recognised: one that answers
 * `supportsExecutionMode` for a batch implements ERC-7579's or ERC-7821's
 * `execute`, which both let the account call it itself (MetaMask's
 * EIP7702StatelessDeleGator, OpenZeppelin's and Solady's ERC-7821, Porto).
 * The ether each call sends comes from the account's own balance, so the
 * transaction itself carries none.
 */
export async function delegatedBatch(
  client: PublicClient,
  account: Address,
  calls: readonly BatchCall[],
): Promise<{ delegate: Address; data: Hex } | null> {
  const delegate = detectDelegation(await client.getCode({ address: account }));
  if (!delegate) return null;
  let supported: boolean;
  try {
    supported = await client.readContract({
      address: account,
      abi: EXECUTION_ABI,
      functionName: "supportsExecutionMode",
      args: [BATCH_EXECUTION_MODE],
    });
  } catch (err) {
    rethrowUnanswered(err);
    return null;
  }
  if (!supported) return null;
  return { delegate, data: encodeBatchExecute(calls) };
}
