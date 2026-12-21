import { expect, test } from "bun:test";
import {
  concatHex,
  type Hex,
  keccak256,
  numberToHex,
  padHex,
  sliceHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  decodeDevnet0Transaction,
  devnet0Request,
  hashDevnet0Transaction,
  jointDevnet0,
  type ProofFrameRpc,
  parseDevnet0Transaction,
  reviewDevnet0Transaction,
  signDevnet0Transaction,
  verifyDevnet0Signatures,
} from "../../src";
import rpcTx from "../fixtures/devnet0/transaction.json";

const tx = parseDevnet0Transaction(rpcTx);
const review = reviewDevnet0Transaction(devnet0Request(tx));
const { serialized, txHash } = hashDevnet0Transaction(tx);
const proof = tx.frames[0];
if (proof.mode !== 3) throw Error();
const publicKey = sliceHex(proof.proof, 0, 36);
const signature = sliceHex(proof.proof, 36);
const message = concatHex([review.sigHash, "0x00000000"]);
const pq = {
  publicKey,
  sign: async (input: Hex) => {
    expect(input).toBe(message);
    return signature;
  },
  verify: async (key: Hex, input: Hex, sig: Hex) =>
    key === publicKey && input === message && sig === signature,
};
const request: ProofFrameRpc = async (q) =>
  q.method === "eth_chainId"
    ? numberToHex(jointDevnet0.chainId)
    : q.params[0] === "0x0"
      ? { number: "0x0", hash: jointDevnet0.genesisHash }
      : { timestamp: numberToHex(jointDevnet0.fork.timestamp) };
test("rebuild the public proof using the extended message and verify the binding", async () => {
  const result = await signDevnet0Transaction(review, { request, signer: pq });
  expect(result.serialized).toBe(serialized);
  expect(result.txHash).toBe(txHash);
  expect(result.txHash).not.toBe(review.sigHash);
  await expect(verifyDevnet0Signatures(tx)).rejects.toThrow();
  for (const bad of [
    { verify: async () => false },
    { sign: async () => "0x" as Hex },
  ])
    await expect(
      signDevnet0Transaction(review, { request, signer: { ...pq, ...bad } }),
    ).rejects.toThrow();
  const altered = structuredClone(tx);
  if (altered.frames[0].mode !== 3) throw Error();
  altered.frames[0].key = keccak256("0x01");
  await expect(
    verifyDevnet0Signatures(altered, async () => true),
  ).rejects.toThrow();
});
test("no signer callback on stale network, cloned review, abort or different key", async () => {
  let calls = 0;
  const host = {
    request,
    signer: {
      ...pq,
      sign: async () => {
        calls++;
        return signature;
      },
    },
  };
  for (const step of [0, 1, 2]) {
    let i = 0;
    await expect(
      signDevnet0Transaction(review, {
        ...host,
        request: async (q) => (i++ === step ? "0x1" : request(q)),
      }),
    ).rejects.toThrow();
  }
  await expect(signDevnet0Transaction({ ...review }, host)).rejects.toThrow();
  await expect(
    signDevnet0Transaction(review, { ...host, signal: AbortSignal.abort() }),
  ).rejects.toThrow();
  await expect(
    signDevnet0Transaction(review, {
      ...host,
      signer: { ...host.signer, publicKey: padHex("0x01", { size: 36 }) },
    }),
  ).rejects.toThrow();
  expect(calls).toBe(0);
  let signed = false;
  await expect(
    signDevnet0Transaction(review, {
      request: async (q) => (signed ? "0x0" : request(q)),
      signer: {
        ...pq,
        sign: async () => {
          signed = true;
          return signature;
        },
      },
    }),
  ).rejects.toThrow();
  expect(signed).toBe(true);
});
test("Devnet 0 secp256k1 signs the 32-byte digest with canonical v,r,s", async () => {
  const account = privateKeyToAccount(padHex("0x01"));
  const req = devnet0Request(tx);
  const p = req.frames[0];
  if (p.mode !== 3) throw Error();
  req.frames = [
    {
      ...p,
      key: padHex(account.address),
      target: padHex("0x81a1", { size: 20 }),
      proofLength: 65,
      limits: { execution: 3100n, state: 0n },
    },
    ...req.frames.slice(1),
  ];
  const r = reviewDevnet0Transaction(req);
  const signed = await signDevnet0Transaction(r, {
    request,
    signer: {
      address: account.address,
      sign: async (hash) => {
        const sig = await account.sign({ hash });
        return concatHex([
          numberToHex(Number(sliceHex(sig, 64)) - 27, { size: 1 }),
          sliceHex(sig, 0, 64),
        ]);
      },
    },
  });
  const verified = decodeDevnet0Transaction(signed.serialized);
  await verifyDevnet0Signatures(verified);
  verified.nonce++;
  await expect(verifyDevnet0Signatures(verified)).rejects.toThrow();
});
