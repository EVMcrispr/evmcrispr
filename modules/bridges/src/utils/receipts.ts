import type { Module, ReceiptLog } from "@evmcrispr/sdk";
import {
  assertTxHash as assertHash,
  chainLabel,
  clientFor,
  ErrorException,
} from "@evmcrispr/sdk";
import {
  type Hex,
  type Log,
  type PublicClient,
  type TransactionReceipt,
  TransactionReceiptNotFoundError,
} from "viem";
import { SUPPORTED_CHAINS } from "../addresses";

export interface SourceEvents {
  chainId: number;
  logs: ReceiptLog[];
}

export interface SourceTx {
  chainId: number;
  hash: Hex;
  logs: Log[];
}

export function assertTxHash(value: string): Hex {
  return assertHash(
    value,
    "<transferId> must be the source-chain transaction hash of the bridge",
  );
}

/**
 * Locate the receipt of a bridge's source transaction. With `fromChainId`
 * the lookup is direct; otherwise every supported chain is probed in
 * parallel (per-chain failures tolerated).
 */
export async function findSourceReceipt(
  module: Module,
  hash: Hex,
  fromChainId?: number,
): Promise<SourceTx> {
  const chains = fromChainId ? [fromChainId] : [...SUPPORTED_CHAINS];
  const results = await Promise.all(
    chains.map(async (chainId) => {
      try {
        const client = await clientFor(module, chainId);
        const receipt = await client.getTransactionReceipt({ hash });
        return receipt ? { chainId, receipt } : null;
      } catch {
        return null;
      }
    }),
  );
  const [found, other] = results.filter((r) => r !== null);
  if (!found) {
    throw new ErrorException(
      `couldn't find transaction ${hash} on ${
        fromChainId ? chainLabel(fromChainId) : "any supported chain"
      }; pass --from-chain <chain> if the source chain isn't configured`,
    );
  }
  if (other)
    throw new ErrorException(
      `transaction ${hash} was found on several chains; pass --from-chain <chain> to select its source`,
    );
  const { chainId, receipt } = found;
  checkSourceReceipt(receipt, hash);
  return { chainId, hash, logs: receipt.logs };
}

/** A failed lookup leaves status unknown. The progress box and claim
 * surface the service error, and cancellation always stops the run. */
export async function statusReading<T>(module: Module, lookup: Promise<T>) {
  try {
    return await lookup;
  } catch {
    module.context?.signal?.throwIfAborted();
    return undefined;
  }
}

export function checkSourceReceipt(receipt: TransactionReceipt, hash: Hex) {
  checkReceipt("Source", receipt, hash);
  if (receipt.status === "reverted")
    throw new ErrorException(
      "The bridge transaction reverted on the source chain",
    );
}

function checkReceipt(
  side: "Source" | "Destination",
  receipt: TransactionReceipt,
  hash: Hex,
) {
  if (receipt.transactionHash?.toLowerCase() !== hash.toLowerCase())
    throw new ErrorException(`${side} receipt belongs to another transaction`);
  if (
    receipt.blockNumber == null ||
    !["success", "reverted"].includes(receipt.status)
  )
    throw new ErrorException(`${side} receipt has no confirmed outcome`);
  for (const log of receipt.logs) {
    if (log.removed)
      throw new ErrorException(`${side} receipt contains a removed log`);
    if (
      log.transactionHash?.toLowerCase() !== hash.toLowerCase() ||
      log.blockNumber !== receipt.blockNumber ||
      (log.transactionIndex != null &&
        receipt.transactionIndex != null &&
        log.transactionIndex !== receipt.transactionIndex) ||
      log.blockHash?.toLowerCase() !== receipt.blockHash?.toLowerCase()
    )
      throw new ErrorException(`${side} receipt contains an inconsistent log`);
  }
}

/** Only an unmined transaction is pending. A lookup failure tells us
 * nothing about the destination, nor does another transaction's receipt. */
export async function destinationReceipt(client: PublicClient, hash: Hex) {
  const receipt = await client
    .getTransactionReceipt({ hash })
    .catch((error) => {
      if (error instanceof TransactionReceiptNotFoundError) return undefined;
      throw error;
    });
  if (receipt) checkReceipt("Destination", receipt, hash);
  return receipt;
}
