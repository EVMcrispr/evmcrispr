import { expect, test } from "bun:test";
import { jointDevnet0, leanSphincs } from "@evmcrispr/viem-frames";
import { type Address, keccak256, padHex, zeroAddress } from "viem";
import { devnet0AccountReview, devnet0FrameAccount } from "../../src";

const publicKey = padHex("0x0123", { size: 36 });
const signer: Address = "0x1111111111111111111111111111111111111111";
const call = {
  mode: "sender" as const,
  target: signer,
  data: "0x" as const,
  value: 7n,
  gas: 30000n,
  stateGas: 200000n,
};
const batch = {
  nonce: 1n,
  fees: { maxFeeWei: 10n ** 18n, maxPriorityFeePerGasWei: 1n },
  verifyGas: 78000n,
  body: [
    { ...call, atomic: true },
    { ...call, value: 12n },
  ],
};
for (const route of [0, 1] as const)
  for (const id of [{ publicKey }, { signer }] as const)
    test(`Devnet 0 ERC-8286 route ${route} with ${"publicKey" in id ? "leanSPHINCS" : "secp256k1"}`, () => {
      const options = { ...id, route };
      const ref = devnet0FrameAccount(options);
      const review = devnet0AccountReview(options, batch);
      const { sender, frames, chainId } = review.request;
      expect(sender).toBe(ref.account);
      expect(chainId).toBe(jointDevnet0.chainId);
      const [p, v, a, b] = frames;
      if (p.mode !== 3 || v.mode !== 1 || a.mode !== 2) throw Error();
      expect(p.key).toBe(
        "publicKey" in id ? keccak256(publicKey) : padHex(signer),
      );
      expect(p.proofLength).toBe(
        "publicKey" in id ? leanSphincs.signatureBytes + 36 : 65,
      );
      expect(v.flags).toBe(3);
      expect(v.data).toContain(ref.validator.toLowerCase().slice(2));
      expect(a.flags).toBe(4);
      expect(b.flags).toBe(0);
      expect(a.target).toBe(route ? sender : signer);
      expect(a.valueWei).toBe(route ? 0n : 7n);
      if (route) expect(a.data).toContain(signer.slice(2));
    });
test("reject ambiguous targets, empty or over-budget batches and omitted gas", () => {
  for (const bad of [
    { body: [] },
    { body: [{ ...call, target: zeroAddress }] },
    { verifyGas: 79000n },
    { body: [{ ...call, gas: undefined }] },
  ]) {
    expect(() =>
      devnet0AccountReview({ publicKey, route: 1 }, { ...batch, ...bad }),
    ).toThrow();
  }
});

test("validate call bytes and amounts before either dispatch route encodes them", () => {
  for (const route of [0, 1] as const)
    for (const bad of [
      { data: "0x1" },
      { data: "0x123" },
      { data: undefined },
      { value: undefined },
      { value: -1n },
      { value: 1n << 256n },
      { target: undefined },
      { atomic: "false" },
    ]) {
      const body = [{ ...call, ...bad }] as typeof batch.body;
      expect(() =>
        devnet0AccountReview({ publicKey, route }, { ...batch, body }),
      ).toThrow();
    }
});

test("bind interpreted EVML batches to one chain and sender", () => {
  const options = { publicKey };
  const { account, profile } = devnet0FrameAccount(options);
  const { body, ...limits } = batch;
  const batchAction = {
    type: "batched" as const,
    from: account,
    chainId: profile.chainId,
    actions: body.map((f) => ({ to: f.target, value: f.value })),
  };
  const review = devnet0AccountReview(options, {
    ...limits,
    actions: [batchAction],
    gas: call.gas,
  });
  expect(review.sigHash).toBe(devnet0AccountReview(options, batch).sigHash);
  for (const change of [
    { from: signer },
    { chainId: 31337 },
    { actions: [{ to: signer, operation: 1 as const }] },
  ]) {
    expect(() =>
      devnet0AccountReview(options, {
        ...limits,
        actions: [{ ...batchAction, ...change }],
        gas: call.gas,
      }),
    ).toThrow();
  }
  expect(() =>
    devnet0AccountReview(options, {
      ...batch,
      actions: [batchAction],
      gas: call.gas,
    }),
  ).toThrow();
});
