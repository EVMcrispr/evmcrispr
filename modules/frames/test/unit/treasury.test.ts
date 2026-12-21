import { expect, it } from "bun:test";
import {
  decodeProofFrameTransaction,
  hashProofFrameInput,
} from "@evmcrispr/viem-frames";
import {
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  keccak256,
  numberToHex,
  padHex,
  parseAbi,
  parseAbiParameters,
  parseSignature,
  sliceHex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  finalizeTreasuryBatch,
  type RecipientGrant,
  reviewTreasuryBatch,
  type TreasuryGrant,
  type TreasuryIntent,
  type TreasuryReview,
  treasuryModuleAction,
} from "../../src";

const alice = privateKeyToAccount(padHex("0x01"));
const bob = privateKeyToAccount(padHex("0x02"));
const wallet = padHex("0x1111", { size: 20 });
const executor = padHex("0x2222", { size: 20 });
const treasury = padHex("0x3333", { size: 20 });
const keys = [alice.address, bob.address];
const grant: TreasuryGrant = {
  wallet,
  executor,
  treasury,
  threshold: 2,
  keys,
  maxTotalValue: 20n,
  maxFee: 10n ** 16n,
};
const transfer = { to: treasury, from: wallet, value: 7n, chainId: 31337 };
const intent: TreasuryIntent = {
  revision: 1n,
  remaining: 20n,
  nonce: 1n,
  signers: keys,
  fees: { maxFeeWei: grant.maxFee, maxPriorityFeePerGasWei: 1n },
  actions: [transfer, { to: treasury, value: 12n }],
};

it("binds the signed draft request to the wallet, executor, revision, transfers and fees", async () => {
  const review: TreasuryReview = reviewTreasuryBatch(grant, intent);
  expect(review.treasury).toBe(treasury);
  expect(review.policyId).toBe(
    "0x1e610498b5997483dd10c6053e1e14d742fb096140aa3a7ff53ee3330df740f3",
  );
  expect(keccak256(review.signingPreimage)).toBe(
    "0x726422e1ad98c753d49bdf0b05d16de518c9ce35a388b95d6536536fabd78cfc",
  );
  expect(review.sigHash).toBe(
    "0x529c540d099d6038d419366a424a649e3d60676821bd70864bccb0621804d6ba",
  );
  expect(review.total).toBe(19n);
  expect(review.request.nonceKeys).toEqual([]);
  expect(review.request.sender).toBe(executor);
  expect(Object.isFrozen(review.request.frames)).toBe(true);
  for (const other of [
    reviewTreasuryBatch(grant, { ...intent, actions: [transfer] }),
    reviewTreasuryBatch(grant, { ...intent, revision: 2n }),
    reviewTreasuryBatch(grant, {
      ...intent,
      fees: { ...intent.fees, maxFeeWei: grant.maxFee - 1n },
    }),
    reviewTreasuryBatch(
      { ...grant, executor: treasury, treasury: executor },
      { ...intent, actions: [{ to: executor, value: 19n }] },
    ),
    reviewTreasuryBatch(
      { ...grant, wallet: alice.address },
      {
        ...intent,
        actions: [
          { to: treasury, value: 7n },
          { to: treasury, value: 12n },
        ],
      },
    ),
  ])
    expect(other.sigHash).not.toBe(review.sigHash);
  const signatures = await Promise.all(
    [alice, bob].map(async (signer) => {
      const { r, s, yParity } = parseSignature(
        await signer.sign({ hash: review.sigHash }),
      );
      return concatHex([numberToHex(yParity!, { size: 1 }), r, s]);
    }),
  );
  const { rawTransaction, txHash } = await finalizeTreasuryBatch(
    review,
    signatures,
  );
  expect(decodeProofFrameTransaction(rawTransaction).sender).toBe(executor);
  expect(hashProofFrameInput(rawTransaction).sigHash).toBe(txHash);
  await expect(
    finalizeTreasuryBatch({ ...review }, signatures),
  ).rejects.toThrow("original");
  await expect(
    finalizeTreasuryBatch(review, [signatures[0], signatures[0]]),
  ).rejects.toThrow();
  await expect(
    finalizeTreasuryBatch(
      reviewTreasuryBatch(grant, { ...intent, nonce: 2n }),
      signatures,
    ),
  ).rejects.toThrow();
});

it("rejects ambiguous grants and transfers before signing", () => {
  for (const change of [
    { wallet: executor },
    { executor: treasury },
    { treasury: zeroAddress },
    { threshold: 0 },
    { threshold: 3 },
    { keys: [alice.address, alice.address] },
    { keys: [bob.address, padHex("0x01", { size: 36 })] },
    { maxFee: 1n << 128n },
    { maxTotalValue: 0n },
  ])
    expect(() =>
      reviewTreasuryBatch({ ...grant, ...change }, intent),
    ).toThrow();
  for (const change of [
    { signers: [alice.address, alice.address] },
    { signers: [alice.address, treasury] },
    { revision: 0n },
    { remaining: 18n },
    { remaining: 21n },
    { actions: [] },
    { actions: Array(9).fill({ to: treasury, value: 1n }) },
    { fees: { ...intent.fees, maxFeeWei: grant.maxFee + 1n } },
    ...[
      { to: wallet },
      { from: executor },
      { operation: 1 as const },
      { data: "0x01" as const },
      { value: 0n },
      { chainId: 1 },
      { hidden: true },
    ].map((c) => ({ actions: [{ ...transfer, ...c }] })),
  ])
    expect(() =>
      reviewTreasuryBatch(grant, { ...intent, ...change }),
    ).toThrow();
  expect(() =>
    treasuryModuleAction(executor, wallet, "kernel", { install: grant }),
  ).toThrow("binding");
});

it("uses the 40-byte claim layout and leaves draft PQ signing disabled", async () => {
  const pq = padHex("0x1234", { size: 40 });
  const hybrid = [alice.address, pq];
  const review = reviewTreasuryBatch(
    { ...grant, keys: hybrid },
    { ...intent, signers: hybrid },
  );
  const proof = review.proofs[1];
  expect(proof.claim).toBe(
    concatHex(["0x2828", pq, padHex("0x", { size: 40 })]),
  );
  expect(proof.proofLength).toBe(6772);
  expect(sliceHex(proof.resolvedClaim, 42)).toBe(review.wideSigHash);
  expect(
    review.request.frames
      .slice(0, 3)
      .reduce((n, f) => n + f.limits.execution, 0n),
  ).toBe(100000n);
  await expect(finalizeTreasuryBatch(review, [])).rejects.toThrow(
    "review only",
  );
});

const first = padHex("0xaaaa", { size: 20 });
const second = padHex("0xbbbb", { size: 20 });
const { treasury: _, ...common } = grant;
const split: RecipientGrant = { ...common, recipients: [second, first] };
const ordered = {
  ...intent,
  actions: [
    { to: second, value: 7n },
    { to: first, value: 11n },
    { to: second, value: 1n },
  ],
};

it("canonicalizes the recipient set but signs every selection in transfer order", () => {
  const review = reviewTreasuryBatch(split, ordered);
  const sorted = { ...split, recipients: [first, second] };
  expect(review.policyId).toBe(
    "0x20f59e21ad9063e9d3447191b4b0aaa834cd411eacb54e61d86550eedfe6f76d",
  );
  expect(review.recipients).toEqual([getAddress(first), getAddress(second)]);
  expect(review.total).toBe(19n);
  expect(review.remaining).toBe(20n);
  expect(review.maxFee).toBe(grant.maxFee);
  expect(review.calls).toEqual(
    ordered.actions.map(({ to, value }) => ({
      target: getAddress(to),
      value,
      callData: "0x",
    })),
  );
  expect(reviewTreasuryBatch(sorted, ordered).signingPreimage).toBe(
    review.signingPreimage,
  );
  expect(
    treasuryModuleAction(wallet, executor, "nexus", { install: split }),
  ).toEqual(
    treasuryModuleAction(wallet, executor, "nexus", { install: sorted }),
  );
  expect(review.request.frames[2]).toMatchObject({
    data: encodeFunctionData({
      abi: parseAbi(["function verify(bytes)"]),
      functionName: "verify",
      args: [
        encodeAbiParameters(
          parseAbiParameters("bytes32,uint64,bytes,uint256[]"),
          [review.policyId, 1n, "0x010001", [7n, 11n, 1n]],
        ),
      ],
    }),
  });
  expect(
    reviewTreasuryBatch(split, {
      ...ordered,
      actions: ordered.actions.map((a) => ({ ...a, to: first })),
    }).sigHash,
  ).not.toBe(review.sigHash);
  expect(
    reviewTreasuryBatch({ ...common, recipients: [treasury] }, intent).policyId,
  ).not.toBe(reviewTreasuryBatch(grant, intent).policyId);
});

it("rejects ambiguous and invalid recipient grants in both paths", () => {
  for (const candidate of [
    { ...split, treasury },
    { ...split, treasury: undefined },
    { ...split, version: 2 },
    ...[
      [],
      [first, getAddress(first)],
      [zeroAddress],
      [wallet],
      [executor],
      [first, second, alice.address, treasury],
    ].map((recipients) => ({ ...split, recipients })),
  ]) {
    expect(() => reviewTreasuryBatch(candidate, ordered)).toThrow();
    expect(() =>
      treasuryModuleAction(wallet, executor, "kernel", { install: candidate }),
    ).toThrow();
  }
  const pq = [padHex("0x01", { size: 40 }), padHex("0x02", { size: 40 })];
  expect(() =>
    reviewTreasuryBatch(
      { ...split, keys: [...pq, alice.address] },
      { ...ordered, signers: pq },
    ),
  ).toThrow("budget");
  expect(() => reviewTreasuryBatch(split, intent)).toThrow();
  expect(() =>
    reviewTreasuryBatch(split, { ...ordered, remaining: 18n }),
  ).toThrow("budget");
});
