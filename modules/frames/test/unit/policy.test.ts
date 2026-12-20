import { expect, test } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  decodeProofFrameTransaction,
  encodeProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import {
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  maxUint256,
  padHex,
  parseAbiParameters,
  zeroAddress,
  zeroHash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as frames from "../../src";
import { frameAccount8286Abi } from "../../src/contracts/artifacts";

const alice = privateKeyToAccount(padHex("0x01"));
const bob = privateKeyToAccount(padHex("0x02"));
const carol = privateKeyToAccount(padHex("0x03"));
const sender = "0x1111111111111111111111111111111111111111";
const payer = "0x2222222222222222222222222222222222222222";
const validator = "0x3333333333333333333333333333333333333333";
const to = "0x4444444444444444444444444444444444444444";
const pq = padHex("0x04", { size: 36 });
const maxFee = 10n ** 13n;
const policy: frames.ThresholdPolicy = {
  threshold: 2,
  keys: [alice.address, bob.address, pq],
  targets: [to],
  maxSpend: 19n,
  maxFee,
  sponsoredSender: zeroAddress,
};
const sponsor: frames.ThresholdPolicy = {
  ...policy,
  threshold: 1,
  keys: [carol.address],
  sponsoredSender: sender,
};
const intent = {
  chainId: 31337,
  sender,
  payer,
  nonce: 2n,
  fees: { maxFeeWei: maxFee, maxPriorityFeePerGasWei: 1n },
  senderKeys: [alice.address, bob.address],
  payerKeys: [carol.address],
  actions: [
    { to, value: 7n },
    { to, value: 12n },
  ],
} as const;
function deployment() {
  return {
    sender: frames.thresholdAccount(sender, validator, policy),
    payer: frames.thresholdAccount(payer, validator, sponsor),
  };
}
function review(
  change: Partial<frames.ThresholdIntent> = {},
  pins = deployment(),
) {
  return frames.reviewThresholdTransaction({ ...intent, ...change }, pins);
}

test("installation bytes match the flat policy ABI and reject invalid bounds or identities", () => {
  expect(frames.encodeThresholdPolicy(policy).toLowerCase()).toBe(
    encodeAbiParameters(
      parseAbiParameters(
        "uint8, bytes[], address[], uint256, uint256, address",
      ),
      [2, policy.keys, [to], 19n, maxFee, zeroAddress],
    ).toLowerCase(),
  );
  for (const patch of [
    { threshold: 0 },
    { threshold: 4 },
    { threshold: 1.5 },
    { threshold: 1, keys: [] },
    ...[
      zeroAddress,
      padHex("0x00", { size: 36 }),
      zeroHash,
      "0x12",
      `0x${"z".repeat(40)}`,
    ].map((key) => ({ keys: [alice.address, key as Hex] })),
    { keys: [alice.address, alice.address.toLowerCase() as Hex] },
    { keys: [pq, pq] },
    {
      keys: Array.from({ length: 9 }, (_, i) =>
        padHex(`0x0${i + 1}`, { size: 20 }),
      ),
    },
    { targets: [] },
    { targets: [to, to] },
    { targets: [zeroAddress] },
    { targets: [sender] },
    {
      targets: Array.from({ length: 17 }, (_, i) =>
        padHex(`0x${(i + 1).toString(16).padStart(2, "0")}`, { size: 20 }),
      ),
    },
    { maxFee: 0n },
    { maxSpend: 0n },
    { maxFee: maxUint256 },
    { maxSpend: maxUint256 },
    { sponsoredSender: sender },
    { sponsoredSender: to },
    { validatorData: "0x00" },
  ])
    expect(() =>
      frames.thresholdAccount(sender, validator, {
        ...policy,
        ...patch,
      } as frames.ThresholdPolicy),
    ).toThrow();
});

test("only the exact direct deployment, selector, installed policy and payment account are supported", () => {
  const pins = deployment();
  for (const patch of [
    { account: payer },
    { validator: sender },
    { route: 1 },
    { config: `${pins.sender.config}00` },
    { accountCodeHash: zeroHash },
    { validatorCodeHash: zeroHash },
    { accountHelperCodeHash: zeroHash },
    { validatorHelperCodeHash: zeroHash },
    { policy: { ...policy, maxSpend: 20n } },
    { validatorData: "0x01" },
    { installed: true },
  ])
    expect(() =>
      review(
        {},
        {
          ...pins,
          sender: { ...pins.sender, ...patch } as frames.ThresholdAccount,
        },
      ),
    ).toThrow();
  for (const payment of [
    null,
    pins.sender,
    frames.thresholdAccount(payer, to, sponsor),
    frames.thresholdAccount(payer, validator, {
      ...sponsor,
      sponsoredSender: validator,
    }),
    frames.thresholdAccount(payer, validator, {
      ...sponsor,
      keys: [carol.address, pq],
    }),
    frames.thresholdAccount(payer, validator, {
      ...sponsor,
      maxFee: maxFee - 1n,
    }),
    frames.thresholdAccount(payer, validator, { ...sponsor, maxSpend: 18n }),
    frames.thresholdAccount(payer, validator, {
      ...sponsor,
      targets: [validator],
    }),
  ])
    expect(() =>
      frames.reviewThresholdTransaction(intent, { ...pins, payer: payment }),
    ).toThrow();
  expect(() =>
    review(
      {},
      {
        ...pins,
        sender: frames.thresholdAccount(sender, validator, {
          ...policy,
          sponsoredSender: payer,
        }),
      },
    ),
  ).toThrow();
});

test("review rejects account pin accessors without invoking them", () => {
  for (const field of ["validator", "policy"] as const) {
    const pins = deployment();
    const value = pins.sender[field];
    let reads = 0;
    Object.defineProperty(pins.sender, field, {
      get() {
        reads++;
        return value;
      },
    });
    expect(() => review({}, pins)).toThrow();
    expect(reads).toBe(0);
  }
});

test("wrong chain, missing or surplus votes, implicit payment, changed payer and fee errors fail before signing", () => {
  for (const options of [{ route: 1 }, { verifyLeanSphincs: true }])
    expect(() =>
      frames.reviewThresholdTransaction(
        intent,
        deployment(),
        options as Parameters<typeof frames.reviewThresholdTransaction>[2],
      ),
    ).toThrow();
  for (const patch of [
    { chainId: 1 },
    { sender: to },
    { payer: undefined },
    { payer: to },
    { payer: sender },
    { nonce: -1n },
    { payerKeys: undefined },
    { payerKeys: [] },
    { payerKeys: [bob.address] },
    { senderKeys: [alice.address] },
    { senderKeys: [alice.address, alice.address] },
    { senderKeys: [alice.address, carol.address] },
    { senderKeys: [alice.address, bob.address, pq] },
    { senderKeys: [alice.address, pq] },
    { fees: { ...intent.fees, maxFeeWei: 1n } },
    { fees: { ...intent.fees, maxFeeWei: maxFee + 1n } },
    { fees: { ...intent.fees, maxPriorityFeePerGasWei: -1n } },
    { route: 1 },
    { nonceKeys: [] },
  ])
    expect(() => review(patch as Partial<frames.ThresholdIntent>)).toThrow();
});

test("EVML native sends produce two ordered SENDER transfers for the trusted interpreter context", async () => {
  const chainId = 31337;
  const interpreter = new Interpreter(createEvml().registry, {
    chainId,
    account: sender,
    transports: {
      [chainId]: custom({
        request: async () => {
          throw Error("offline");
        },
      }),
    },
  });
  const actions = await interpreter.interpret(
    `send ${to} --value 7\nsend ${to} --value 12`,
  );
  const r = review({ actions });
  expect(r.transfers).toEqual(intent.actions);
  expect(r.totalWei).toBe(19n);
  expect(r.maxCost).toBeGreaterThan(0n);
  expect(r.maxCost).toBeLessThan(maxFee);
  expect(r.transaction.request).toMatchObject({
    chainId: 31337n,
    nonce: 2n,
    sender,
    fees: intent.fees,
    nonceKeys: [],
    blobVersionedHashes: [],
  });
  const data = encodeFunctionData({
    abi: frameAccount8286Abi,
    functionName: "verify",
    args: [
      encodeAbiParameters(parseAbiParameters("address,bytes"), [
        validator,
        "0x",
      ]),
    ],
  });
  expect(r.transaction.request.frames.slice(3)).toMatchObject([
    { mode: 1, flags: 2, target: null, data },
    { mode: 1, flags: 1, target: payer, data },
    { mode: 2, flags: 0, valueWei: 7n, target: to, data: "0x" },
    { mode: 2, flags: 0, valueWei: 12n, target: to, data: "0x" },
  ]);
  expect(JSON.parse(JSON.stringify(r))).toMatchObject({
    sender,
    payer,
    totalWei: "19",
    worstCaseFeeWei: "10000000000000",
    budgetModel: "proofFrameBudget",
    approvals: "unobserved",
    proofs: "requested",
    nonce: "2",
    relay: {
      expected: "FrameTxVerifyGasTooHigh",
      work: "1009300",
      limit: "300000",
    },
    authorities: [
      { account: sender, validator, threshold: 2, scope: "execution" },
      { account: payer, validator, threshold: 1, scope: "payment" },
    ],
  });
  actions.length = 0;
  expect(r.transfers).toHaveLength(2);
  expect(Object.isFrozen(r.authorities[0].selected)).toBe(true);
  expect(Object.isFrozen(r.transfers[0])).toBe(true);
  expect(
    review({ actions: [{ to, value: 1n, from: sender, chainId }] }).totalWei,
  ).toBe(1n);
});

test("reject non-native, ambiguous, malformed, over-limit and late disallowed transfers", () => {
  const a = intent.actions[0];
  for (const patch of [
    { from: payer },
    { chainId: 1 },
    { from: undefined },
    { chainId: "31337" },
    { type: "wallet" },
    { actions: [a] },
    { value: "7" },
    { value: 0n },
    { value: -1n },
    { value: 13n },
    { to: payer },
    { to: sender },
    { to: validator },
    { to: zeroAddress },
    { to: null },
    { data: "0x" },
    { data: "0x12" },
    { gas: 1n },
    { nonce: 2n },
    { maxFeePerGas: 1n },
    { rpcUrl: "hidden" },
    { receiptCheck: {} },
    { [Symbol("unknown")]: 1 },
  ])
    expect(() => review({ actions: [a, { ...a, ...patch }] })).toThrow();
  for (const actions of [
    [],
    [a, [a]],
    Array.from({ length: 17 }, () => ({ to, value: 1n })),
    Array(1),
    [Object.create(a)],
    Object.defineProperty([a], "0", { get: () => a }),
    [Object.defineProperty({ ...a }, "data", { value: "0x11" })],
  ])
    expect(() => review({ actions })).toThrow();
});

test("self payment requires explicit matching intent and no second role", () => {
  const pins = { sender: deployment().sender, payer: null };
  const self: frames.ThresholdIntent = {
    ...intent,
    payer: sender,
    payerKeys: [],
  };
  const result = frames.reviewThresholdTransaction(self, pins);
  expect(result.authorities).toMatchObject([
    { scope: "execution and payment", account: sender },
  ]);
  expect(result.transaction.request.frames[2]).toMatchObject({
    mode: 1,
    flags: 3,
  });
  expect(() =>
    frames.reviewThresholdTransaction(
      { ...self, payerKeys: [carol.address] },
      pins,
    ),
  ).toThrow();
  expect(() => frames.reviewThresholdTransaction(self, deployment())).toThrow();
});

async function sign(hash: Hex, signer: typeof alice): Promise<Hex> {
  const sig = await signer.sign({ hash });
  return `0x${sig.endsWith("1b") ? "00" : "01"}${sig.slice(2, -2)}`;
}

test("finalization verifies the reviewed keys in order and rejects altered requests and payloads", async () => {
  const r = review();
  const signatures = await Promise.all(
    [alice, bob, carol].map((account) => sign(r.sigHash, account)),
  );
  const pending = frames.finalizeThresholdTransaction(r, signatures);
  const original = signatures.slice();
  signatures.reverse();
  const final = await pending;
  expect(final.verifiedKeys).toEqual(
    [alice.address, bob.address, carol.address].map(
      (a) => a.toLowerCase() as Hex,
    ),
  );
  expect(final.txHash).toBe(r.sigHash);
  expect(
    await frames.finalizeThresholdTransaction(r, final.rawTransaction),
  ).toEqual(final);
  const [a, b, c] = original;
  for (const proofs of [
    [a, b],
    [a, b, c, a],
    Object.assign([a, b, c], { extra: c }),
    [a, b, b],
    [b, a, c],
    [a, a, c],
    [a, "0x" as Hex, c],
  ]) {
    await expect(
      frames.finalizeThresholdTransaction(r, proofs),
    ).rejects.toThrow();
  }
  await expect(
    frames.finalizeThresholdTransaction({ ...r, payer: sender }, original),
  ).rejects.toThrow(/review/);
  await expect(
    frames.finalizeThresholdTransaction(review({ nonce: 3n }), original),
  ).rejects.toThrow();
  const tx = decodeProofFrameTransaction(final.rawTransaction);
  for (const [index, patch] of [
    [0, { target: validator }],
    [0, { key: padHex(carol.address) }],
    [1, { message: padHex("0x01") }],
    [4, { target: validator }],
    [5, { valueWei: 6n }],
  ] as const) {
    const raw = encodeProofFrameTransaction({
      ...tx,
      frames: tx.frames.map((f, i) => (i === index ? { ...f, ...patch } : f)),
    });
    await expect(frames.finalizeThresholdTransaction(r, raw)).rejects.toThrow();
  }
  await expect(
    frames.finalizeThresholdTransaction(r, original, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
});

test("leanSPHINCS is pinned to the reviewed key and extended message, honors cancellation and redacts verifier errors", async () => {
  for (const mode of ["refuse", "cancel", "throw"]) {
    const controller = new AbortController();
    let checked: Hex[] = [];
    const r = frames.reviewThresholdTransaction(
      { ...intent, senderKeys: [pq, alice.address] },
      deployment(),
      {
        verifyLeanSphincs: async (key, message, proof) => {
          checked = [key, message, proof];
          if (mode === "cancel") controller.abort();
          if (mode === "throw") throw Error("secret");
          return false;
        },
      },
    );
    expect(r.authorities[0].selected[0]).toEqual({
      key: pq,
      scheme: "leanSPHINCS",
      verifier: "0x00000000000000000000000000000000000081a3",
    });
    const proof = padHex("0x01", { size: 5646 });
    const pending = frames.finalizeThresholdTransaction(
      r,
      [proof, await sign(r.sigHash, alice), await sign(r.sigHash, carol)],
      controller.signal,
    );
    if (mode === "cancel")
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    else
      await expect(pending).rejects.toThrow(
        /^Threshold proof verification failed$/,
      );
    expect(checked).toEqual([pq, `${r.sigHash}00000000`, proof]);
  }
});
