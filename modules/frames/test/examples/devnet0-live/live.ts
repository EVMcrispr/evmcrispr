import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  decodeDevnet0Receipt,
  devnet0Budget,
  type LeanSphincsSigner,
  parseDevnet0Transaction,
  signDevnet0Transaction,
} from "@evmcrispr/viem-frames";
import { type Address, type Hex, numberToHex, type PublicClient } from "viem";
import { devnet0FrameAccount } from "../../../src";
import { reviewBatch, sendOnce } from "./batch";
import { assertReady, readNetwork } from "./setup";

export async function submitBatch(
  rpc: PublicClient,
  dir: string,
  recipient: Address,
  signer: LeanSphincsSigner,
  approved: Hex,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (existsSync(join(dir, "frames.hash")))
    throw Error("Frame attempt recorded. Use status only.");
  const publicKey = signer.publicKey;
  const ref = devnet0FrameAccount({ publicKey });
  const review = await reviewBatch(publicKey, recipient);
  if (review.sigHash !== approved) throw Error("Batch approval mismatch");
  async function revalidate() {
    await assertReady(rpc, ref, recipient);
    const { baseFeePerGas } = await rpc.getBlock({ blockTag: "latest" });
    if (baseFeePerGas == null) throw Error("Missing base fee");
    devnet0Budget(review.request, baseFeePerGas);
    signal?.throwIfAborted();
  }
  await revalidate();
  const { serialized, txHash } = await signDevnet0Transaction(review, {
    request: (q) =>
      rpc.request(q.method === "eth_chainId" ? { method: q.method } : q, {
        retryCount: 0,
      }),
    signer,
    signal,
  });
  await revalidate();
  await sendOnce(dir, "frames", txHash, () =>
    rpc.request(
      { method: "eth_sendRawTransaction", params: [serialized] },
      { retryCount: 0 },
    ),
  );
  return txHash;
}

// Only raw RPC responses preserve the Devnet 0 fields. A null receipt
// cannot establish a drop, even if the transaction lookup is empty.
export async function readIncluded(rpc: PublicClient, hash: Hex) {
  await readNetwork(rpc);
  const receipt = await rpc.request({
    method: "eth_getTransactionReceipt",
    params: [hash],
  });
  if (!receipt) return null;
  const raw = await rpc.request({
    method: "eth_getTransactionByHash",
    params: [hash],
  });
  if (
    !raw ||
    raw.hash !== hash ||
    raw.blockHash !== receipt.blockHash ||
    raw.blockNumber !== receipt.blockNumber ||
    raw.transactionIndex !== receipt.transactionIndex
  )
    throw Error("Transaction and receipt do not identify the same inclusion");
  const tx = parseDevnet0Transaction(raw);
  const result = decodeDevnet0Receipt(tx, receipt);
  const block = await rpc.request({
    method: "eth_getBlockByNumber",
    params: [numberToHex(result.blockNumber), false],
  });
  if (
    !block ||
    block.hash !== result.blockHash ||
    block.number !== receipt.blockNumber ||
    block.transactions[Number(receipt.transactionIndex)] !== hash
  )
    throw Error("Transaction missing from canonical block");
  return { ...result, tx };
}
