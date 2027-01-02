import {
  assertTxHash,
  chainLabel,
  checkLogOrigin,
  clientFor,
  ErrorException,
  type Module,
  resolveChainId,
} from "@evmcrispr/sdk";
import type {
  Block,
  Hex,
  PublicClient,
  Transaction,
  TransactionReceipt,
} from "viem";
import {
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
} from "viem";

export interface TxContext {
  chainId: number;
  hash: Hex;
  tx: Transaction;
  /** Null while the transaction is still pending. */
  receipt: TransactionReceipt | null;
  client: PublicClient;
  /** Lazily fetched (and memoized) block the tx was mined in. */
  getBlock(): Promise<Block>;
}

/* Mined transactions are immutable, so contexts are cached without a TTL —
 * a summary call followed by field reads on the same hash costs one RPC
 * round-trip set. Pending contexts (no receipt yet) are NOT cached. */
const MAX_ENTRIES = 20;
const cache = new WeakMap<Module, Map<string, TxContext>>();

/**
 * Resolve a transaction on the requested chain (default: the module's
 * current chain) into its tx + receipt pair.
 */
export async function resolveTxContext(
  module: Module,
  hashArg: unknown,
  chainArg?: unknown,
): Promise<TxContext> {
  const hash = assertTxHash(String(hashArg));
  const chainId =
    chainArg !== undefined
      ? resolveChainId(chainArg)
      : await module.getChainId();

  let contexts = cache.get(module);
  if (!contexts) {
    contexts = new Map();
    cache.set(module, contexts);
  }
  const key = `${chainId}:${hash.toLowerCase()}`;
  const cached = contexts.get(key);
  if (cached) return cached;

  const client = await clientFor(module, chainId);

  let tx: Transaction;
  try {
    tx = (await client.getTransaction({ hash })) as Transaction;
  } catch (error) {
    if (!(error instanceof TransactionNotFoundError)) throw error;
    throw new ErrorException(
      `transaction ${hash} not found on ${chainLabel(chainId)} — pass the chain as a second argument if it's on another chain`,
    );
  }

  // A transaction can exist but not be mined yet — degrade to a pending
  // context instead of failing the fields that only need the tx itself.
  if (tx.hash?.toLowerCase() !== hash.toLowerCase())
    throw new ErrorException(`Unexpected transaction for ${hash}`);
  const receipt = await client
    .getTransactionReceipt({ hash })
    .catch((error) => {
      if (
        error instanceof TransactionReceiptNotFoundError &&
        tx.blockHash === null
      )
        return null;
      throw error;
    });

  if (receipt) {
    // A pending transaction can be mined between the two RPC calls.
    // When both answers name a block, they must describe the same one.
    if (
      receipt.transactionHash?.toLowerCase() !== hash.toLowerCase() ||
      !receipt.blockHash ||
      receipt.blockNumber == null ||
      (tx.blockHash != null &&
        tx.blockHash.toLowerCase() !== receipt.blockHash.toLowerCase()) ||
      (tx.blockNumber != null && tx.blockNumber !== receipt.blockNumber)
    )
      throw new ErrorException(
        `Inconsistent transaction or block in receipt for ${hash}`,
      );
    for (const log of receipt.logs) checkLogOrigin(receipt, log);
  }
  let block: Promise<Block> | undefined;
  const context: TxContext = {
    chainId,
    hash,
    tx,
    receipt,
    client,
    async getBlock() {
      const { blockHash, blockNumber } = requireReceipt(context);
      block ??= client
        .getBlock({ blockHash })
        .then((found) => {
          if (
            found.hash?.toLowerCase() !== blockHash.toLowerCase() ||
            found.number !== blockNumber
          )
            throw new ErrorException(
              `Unexpected block for transaction ${hash}`,
            );
          return found;
        })
        .catch((error) => {
          block = undefined;
          throw error;
        });
      return block;
    },
  };

  if (receipt) {
    if (contexts.size >= MAX_ENTRIES) {
      const oldest = contexts.keys().next().value;
      if (oldest) contexts.delete(oldest);
    }
    contexts.set(key, context);
  }
  return context;
}

/** Receipt of a mined tx, or a clear error for pending ones. */
export function requireReceipt(context: TxContext): TransactionReceipt {
  if (!context.receipt) {
    throw new ErrorException(
      `transaction ${context.hash} is still pending — no receipt yet`,
    );
  }
  return context.receipt;
}

/**
 * Total fee paid in wei, including execution gas, blob gas and the L1
 * data fee on OP-stack chains when the receipt carries one.
 */
export function computeFee(receipt: TransactionReceipt): bigint {
  const execution = receipt.gasUsed * receipt.effectiveGasPrice;
  const blobs = (receipt.blobGasPrice ?? 0n) * (receipt.blobGasUsed ?? 0n);
  const l1Fee = (receipt as { l1Fee?: unknown }).l1Fee;
  return execution + blobs + (typeof l1Fee === "bigint" ? l1Fee : 0n);
}
