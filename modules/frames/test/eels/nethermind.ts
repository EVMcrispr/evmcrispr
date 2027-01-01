import assert from "node:assert/strict";
import { decodeProofFrameTransaction } from "@evmcrispr/viem-frames";
import { keccak256 } from "viem";
import {
  type Accounts,
  type Result,
  transition,
} from "../../scripts/session/transition";
import type { Fixtures } from "./run";

export {
  type Accounts,
  coinbase,
  type Setup,
  transition,
  transitionFromState,
} from "../../scripts/session/transition";

function check(
  { setup, tests, helper, receiver, pq }: Fixtures,
  { receipts, rejected }: Result,
  final: Accounts,
) {
  const refused = tests.flatMap((test, i) =>
    "reject" in test
      ? [
          {
            index: setup.length + i,
            error: {
              "VERIFY frame failed": "VERIFY frame reverted",
              "proof frame claim does not hold":
                "PROOF frame claim does not hold",
              "nonce too low": "frame transaction nonce too low",
            }[test.reject],
          },
        ]
      : [],
  );
  assert.deepEqual(rejected, refused);
  assert.equal(receipts.length, setup.length + tests.length - refused.length);
  for (const [i, raw] of setup.entries()) {
    assert.equal(receipts[i].transactionHash, keccak256(raw));
    assert.equal(receipts[i].status, "0x1");
  }
  let index = setup.length;
  let received = 0n;
  const senders = new Map<string, { balance: bigint; nonce: bigint }>();
  for (const test of tests) {
    if ("reject" in test) continue;
    const receipt = receipts[index++];
    assert.equal(receipt.transactionHash, test.hash, test.label);
    // t8n flattens per-frame receipts to one aggregate success bit.
    assert.equal(
      receipt.status,
      test.status.includes(0) ? "0x0" : "0x1",
      test.label,
    );
    const { sender, nonce } = decodeProofFrameTransaction(test.raw);
    if (pq)
      console.log(
        test.label,
        receipt.transactionHash,
        "payer",
        sender,
        "gas",
        Number(receipt.gasUsed),
        "status",
        receipt.status,
      );
    const account = senders.get(sender) ?? { balance: 10n ** 18n, nonce: 2n };
    assert.equal(nonce, account.nonce, test.label);
    const sent = BigInt(test.transferred ?? 0);
    received += sent;
    account.balance -= 2n * BigInt(receipt.gasUsed) + sent;
    account.nonce++;
    senders.set(sender, account);
  }
  for (const [address, account] of senders) {
    assert.equal(BigInt(final[address].balance), account.balance);
    assert.equal(BigInt(final[address].nonce!), account.nonce);
  }
  assert.equal(BigInt(final[receiver].balance), received);
  assert.equal(BigInt(final[helper.toLowerCase()].balance), 10n ** 22n);
  console.log(
    "Nethermind passed",
    tests.length,
    "cases including",
    refused.length,
    "rejections",
  );
}

export async function replay(plan: Fixtures) {
  const { result, final } = await transition(plan);
  check(plan, result, final);
  return { result, final };
}
