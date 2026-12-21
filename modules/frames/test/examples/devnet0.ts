// Offline only. Verify a recorded RPC result, then exercise the Devnet 0
// format with a public test identity. No endpoints or broadcast callbacks.
import assert from "node:assert/strict";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  decodeDevnet0Receipt,
  decodeDevnet0Transaction,
  devnet0Budget,
  hashDevnet0Transaction,
  jointDevnet0,
  type ProofFrameRpc,
  parseDevnet0Transaction,
  signDevnet0Transaction,
  verifyDevnet0Signatures,
} from "@evmcrispr/viem-frames";
import { custom, numberToHex } from "viem";
import batchReceipt from "../../../../packages/viem-frames/test/fixtures/devnet0/evmcrispr-receipt.json";
import batchTx from "../../../../packages/viem-frames/test/fixtures/devnet0/evmcrispr-transaction.json";
import receipt from "../../../../packages/viem-frames/test/fixtures/devnet0/receipt.json";
import rpcTx from "../../../../packages/viem-frames/test/fixtures/devnet0/transaction.json";
import { devnet0AccountReview, devnet0FrameAccount } from "../../src";
import { leanSphincsTestSigner } from "../eels/signer";

const signer = await leanSphincsTestSigner();
const mined = parseDevnet0Transaction(rpcTx);
await verifyDevnet0Signatures(mined, signer.verify);
const result = decodeDevnet0Receipt(mined, receipt);
assert.equal(result.txHash, rpcTx.hash);
assert.equal(result.gasUsed, 385184n);
console.log(
  "Verified recorded Devnet 0 proof and receipt",
  result.txHash,
  result.gasUsed,
  "gas",
);
const modified = structuredClone(mined);
modified.nonce++;
await assert.rejects(verifyDevnet0Signatures(modified, signer.verify));

// Verify the previously mined ERC-8286 transaction with public data only.
// This is an offline replay. Current canonical inclusion needs a live node.
const batch = parseDevnet0Transaction(batchTx);
await verifyDevnet0Signatures(batch, signer.verify);
const included = decodeDevnet0Receipt(batch, batchReceipt);
assert.equal(included.blockNumber, 50341n);
assert.equal(included.gasUsed, 397344n);
assert.deepEqual(
  included.frames.map((f) => f.outcome),
  Array(4).fill("committed"),
);
assert.deepEqual(
  included.frames.slice(2).map((f) => BigInt(f.logs[0].data)),
  [7n, 12n],
);
console.log(
  "Verified recorded ERC-8286 batch offline",
  included.txHash,
  "block",
  included.blockNumber,
  "gas",
  included.gasUsed,
);

// These reads stand in for chain identity checks in this offline example.
const request: ProofFrameRpc = async (q) => {
  if (q.method === "eth_chainId") return rpcTx.chainId;
  return q.params[0] === "0x0"
    ? { number: "0x0", hash: jointDevnet0.genesisHash }
    : { timestamp: rpcTx.blockTimestamp };
};
const chainId = Number(jointDevnet0.chainId);
const recipient = numberToHex(0x1234, { size: 20 });
const script = `batch (
  send ${recipient} --value 7
  send ${recipient} --value 12
)`;
for (const route of [0, 1] as const) {
  const options = { publicKey: signer.publicKey, route };
  const interpreter = new Interpreter(createEvml().registry, {
    chainId,
    account: devnet0FrameAccount(options).account,
    transports: {
      [chainId]: custom({
        request: async () => {
          throw Error("Offline example");
        },
      }),
    },
  });
  const review = devnet0AccountReview(options, {
    nonce: 2n,
    fees: { maxFeeWei: 10n ** 16n, maxPriorityFeePerGasWei: 1n },
    verifyGas: 78000n,
    actions: await interpreter.interpret(script),
    gas: 30000n,
  });
  assert.deepEqual(
    review.request.frames.map((f) => f.flags),
    [0, 3, 4, 0],
  );
  const budget = devnet0Budget(review.request, 1n);
  const signed = await signDevnet0Transaction(review, { request, signer });
  const tx = decodeDevnet0Transaction(signed.serialized);
  assert.equal(hashDevnet0Transaction(tx).txHash, signed.txHash);
  assert.equal(signed.sigHash, review.sigHash);
  console.log(
    "Signed offline test batch on route",
    route,
    signed.txHash,
    "max gas",
    budget.maxGas,
  );
}
