// Run the same signed plan in order. Only type-2 setup ever reaches t8n's
// initial snapshot. Anvil hosts that snapshot and receives no transactions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { silentReport } from "@evmcrispr/sdk/host";
import { startNode } from "@evmcrispr/test-utils";
import {
  decodeProofFrameTransaction,
  reviewProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  createTestClient,
  type Hex,
  http,
  padHex,
  size,
} from "viem";
import { createEthereumJSBackend } from "../../../sim/src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";
import { simulateProofFrameTransaction } from "../../src";
import { type Accounts, replay, transition } from "./nethermind";
import type { Fixtures } from "./run";
import { leanSphincsTestSigner } from "./signer";

type Trace = {
  payer: Address;
  gas: number;
  frames: { status: number; execution: number; state: number; logs: number }[];
};

async function load(url: string, alloc: Accounts) {
  const node = createTestClient({ mode: "anvil", transport: http(url) });
  for (const [key, account] of Object.entries(alloc)) {
    const address = key as Address;
    if (account.code) await node.setCode({ address, bytecode: account.code });
    if (account.nonce)
      await node.setNonce({ address, nonce: Number(account.nonce) });
    await node.setBalance({ address, value: BigInt(account.balance) });
    for (const [slot, value] of Object.entries(account.storage ?? {}))
      await node.setStorageAt({
        address,
        index: padHex(slot as Hex),
        value: padHex(value),
      });
  }
  await node.setNextBlockBaseFeePerGas({ baseFeePerGas: 1n });
  await node.mine({ blocks: 1 });
}

const logFields = ({
  address,
  topics,
  data,
}: {
  address: string;
  topics: readonly string[];
  data: string;
}) => ({
  address: address.toLowerCase(),
  topics: topics.map((t) => t.toLowerCase()),
  data: data.toLowerCase(),
});

function reviewOf(raw: Hex) {
  const tx = decodeProofFrameTransaction(raw);
  return reviewProofFrameTransaction({
    ...tx,
    frames: tx.frames.map((frame) => {
      if (frame.mode !== 3) return frame;
      const { proof, ...claim } = frame;
      return { ...claim, proofLength: size(proof) };
    }),
  });
}

type Balances = { balance: bigint; nonce: bigint; received: bigint };
function checkReceipt({
  receipt,
  sender,
  native,
  trace,
  test,
  before,
  after,
}: {
  receipt: Awaited<ReturnType<typeof simulateProofFrameTransaction>>;
  sender: Address;
  native: Awaited<ReturnType<typeof replay>>["result"]["receipts"][number];
  trace: Trace;
  test: Fixtures["tests"][number];
  before: Balances;
  after: Balances;
}) {
  const gain = after.received - before.received;
  const rollback = native.status === "0x0";
  assert.equal(receipt.txHash, native.transactionHash);
  assert.equal(receipt.execution, rollback ? "reverted" : "success");
  assert.equal(receipt.authorization, "verified");
  assert.equal(receipt.relayEligibility, "unknown");
  const validation = receipt.validation;
  assert.equal(validation.proof, "verified");
  assert.equal(validation.hasClaim, true);
  assert.equal(validation.approve, 3);
  assert(
    "claimStep" in validation && validation.claimStep < validation.approvalStep,
  );
  assert.equal(receipt.payer.toLowerCase(), trace.payer);
  assert.equal(receipt.payer, sender);
  assert.equal(after.nonce, before.nonce + 1n);
  // Two linked transfers or a single validator change.
  assert.equal(
    gain,
    receipt.frameReceipts.length === 4 && !rollback ? 19n : 0n,
  );
  assert.equal(receipt.gasEstimated, false);
  assert.equal(receipt.gasUsed, BigInt(native.gasUsed));
  assert.equal(receipt.fee, 2n * BigInt(native.gasUsed));
  assert.equal(before.balance - after.balance - gain, receipt.fee);
  assert.deepEqual(receipt.logs.map(logFields), native.logs.map(logFields));
  assert.deepEqual(
    receipt.frameReceipts.map((f) => ({
      status: { success: 1, reverted: 0, skipped: 2, impersonated: -1 }[
        f.status
      ],
      execution: Number(f.gasUsed),
      state: Number(f.stateGasUsed),
      logs: f.logs.length,
    })),
    trace.frames,
  );
  // The only failing bodies in the PQ plan have two linked calls.
  assert.deepEqual(
    receipt.frameReceipts.flatMap((f, j) => (f.rolledBack ? [j] : [])),
    rollback ? [2] : [],
  );
  // Each accepted PQ signature hits the floor. The two secp installs do not.
  const delta = BigInt(trace.gas) - receipt.gasUsed;
  assert.equal(delta, test.pqClaim ? 93336n : 3000n);
  console.log(
    " ",
    receipt.execution,
    "· authorization verified (HASCLAIM, APPROVE 3) · relay eligibility unknown",
    {
      payer: receipt.payer,
      before,
      after,
      gas: receipt.gasUsed,
      feeWei: receipt.fee,
      eelsFeeWei: 2 * trace.gas,
      eelsGas: trace.gas,
      eelsExtraGas: delta,
      frames: trace.frames,
    },
  );
}

// A client rejection can have several causes. Require the precise check
// reached by this fixture, including VERIFY for a valid but unrelated key.
const invalidProof = "Invalid leanSPHINCS proof";
const denied = "Reference validation failed to confirm HASCLAIM and APPROVE";
const missingValidator = `${denied} (InvalidSelection)`;
const stale = "Stale proof review nonce on fork";
const localRejections: Record<string, string> = {
  "changed call data 0": invalidProof,
  "changed call data 1": invalidProof,
  "legacy only 0": missingValidator,
  "legacy only 1": missingValidator,
  "replayed nonce 0": stale,
  "replayed nonce 1": stale,
  "wrong public key": denied,
  "valid secp claim with PQ validator":
    "Unexpected reference or helper code on fork",
  "PQ proof sent to secp verifier": "Unsupported self-paid proof frame review",
  "unexpected validator data": "Unsupported reference validator data",
  "removed secp 0": missingValidator,
  "removed secp 1": missingValidator,
};

export async function compare(plan: Fixtures) {
  assert(plan.pq && process.env.EELS_PYTHON);
  assert.equal(plan.tests.length, 24);
  const traces: (Trace | null)[] = JSON.parse(
    execFileSync(
      process.env.EELS_PYTHON,
      [`${import.meta.dir}/execute.py`, "--compare"],
      { encoding: "utf8", input: JSON.stringify(plan) },
    ),
  );
  assert.equal(traces.length, plan.tests.length);
  const { final: initial } = await transition({ ...plan, tests: [] });
  const { result, final } = await replay(plan);
  assert.equal(result.rejected.length, 12);
  // Verify against the key on the wire. The wrong-key case must reach VERIFY.
  const { verify } = await leanSphincsTestSigner();
  const chainId = 31337;
  const node = await startNode([
    "--chain-id",
    String(chainId),
    "--accounts",
    "0",
    "--timestamp",
    "1799999999",
    "--base-fee",
    "1",
  ]);
  try {
    await load(node.url, initial);
    for (const [name, create] of [
      ["ethereumjs", createEthereumJSBackend],
      ["revm", createRevmBackend],
    ] as const) {
      const backend = await create({ chainId, upstreamRpcUrl: node.url });
      let index = plan.setup.length;
      const senders = new Set<Address>();
      for (const [i, test] of plan.tests.entries()) {
        const review = reviewOf(test.raw);
        assert.equal(review.txHash, test.hash);
        const { sender } = review.request;
        senders.add(sender);
        const sim = backend.simContext!(
          { from: sender, chainId },
          { report: silentReport },
        );
        assert.equal(sim.baseFee, 1n);
        const state = async () => ({
          balance: await sim.getBalance(sender),
          nonce: await sim.getNonce(sender),
          received: await sim.getBalance(plan.receiver),
        });
        const before = await state();
        const run = () =>
          simulateProofFrameTransaction(review, sim, {
            rawTransaction: test.raw,
            verifyLeanSphincs: verify,
          });
        const trace = traces[i];
        console.log(name, i, test.label, review.txHash);
        if ("reject" in test) {
          assert.equal(trace, null);
          await assert.rejects(run, (error: Error) => {
            const expected = localRejections[test.label];
            assert(expected, `Missing local rejection for ${test.label}`);
            assert.equal(error.message, expected, test.label);
            const authorization = [
              invalidProof,
              denied,
              missingValidator,
            ].includes(expected)
              ? "failed"
              : "unknown";
            console.log(
              `  execution skipped · authorization ${authorization} · relay eligibility unknown · rejected`,
              error.message,
            );
            return true;
          });
          assert.deepEqual(await state(), before);
          continue;
        }
        assert(trace);
        const native = result.receipts[index++];
        const receipt = await run();
        const after = await state();
        checkReceipt({ receipt, sender, native, trace, test, before, after });
      }
      assert.equal(index, result.receipts.length);
      const sim = backend.simContext!({ chainId }, { report: silentReport });
      for (const sender of senders) {
        const account = final[sender.toLowerCase()];
        assert.equal(await sim.getBalance(sender), BigInt(account.balance));
        assert.equal(await sim.getNonce(sender), BigInt(account.nonce!));
      }
      assert.equal(
        await sim.getBalance(plan.receiver),
        BigInt(final[plan.receiver].balance),
      );
      console.log(
        name,
        "matched",
        plan.tests.length,
        "cases · t8n aggregate receipts and balances · EELS frame receipts",
      );
    }
  } finally {
    node.kill();
  }
}
