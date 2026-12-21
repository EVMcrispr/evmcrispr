import { expect, test } from "bun:test";
import { type Hex, keccak256, numberToHex, sliceHex, zeroHash } from "viem";
import {
  devnet0Budget,
  devnet0Request,
  hashDevnet0Transaction,
} from "../../src/devnet0";
import {
  decodeDevnet0Receipt,
  parseDevnet0Transaction,
} from "../../src/devnet0-rpc";
import { jointDevnet0 } from "../../src/proof-profile";
import receipt from "../fixtures/devnet0/receipt.json";
import rpc from "../fixtures/devnet0/transaction.json";

// eth_getTransactionByHash and eth_getTransactionReceipt from the joint
// hegota-devnet-0 RPC at block 0x213e, fetched 2026-12-21.
test("imports a mined leanSPHINCS transfer and checks its proof-dependent ID", () => {
  const tx = parseDevnet0Transaction(rpc);
  expect(tx.frames[1].target).toBeNull();
  const proof = tx.frames[0];
  if (proof.mode !== 3) throw Error("expected proof");
  expect(proof.key).toBe(keccak256(sliceHex(proof.proof, 0, 36)));
  expect(proof.message).toBe(numberToHex(0, { size: 32 }));
  const { txHash, sigHash } = hashDevnet0Transaction(tx);
  expect(txHash).toBe(rpc.hash as Hex);
  expect(sigHash).toBe(
    "0x8644bbdd5d653d407e1ac57f8bea6d03e3c47517fde91a7ca618f9333b2e7093",
  );
  const budget = devnet0Budget(devnet0Request(tx), 0n, 0n);
  expect(budget.maxGas).toBe(BigInt(rpc.gas));
  expect(budget.floor).toBe(BigInt(receipt.gasUsed));
  const included = decodeDevnet0Receipt(tx, receipt);
  expect(included.txHash).toBe(rpc.hash as Hex);
  expect(included.blockNumber).toBe(0x213en);
  expect(included.gasUsed).toBe(385184n);
  expect(included.frames.map((f) => f.outcome)).toEqual([
    "committed",
    "committed",
    "committed",
  ]);
  expect(included.frames[2].logs[0].data).toBe(
    numberToHex(tx.frames[2].valueWei, { size: 32 }),
  );
});

test("rejects malformed, incomplete, or altered JSON transactions", () => {
  for (const invalid of [
    { type: "0x2" },
    { frames: [] },
    { chainId: "0x1" },
    { nonce: "0x02" },
    { sender: rpc.frames[2].target },
    { nonceKeys: ["0x1"] },
    { maxFee: undefined },
    { hash: receipt.blockHash },
    { blobVersionedHashes: null },
  ]) {
    expect(() => parseDevnet0Transaction({ ...rpc, ...invalid })).toThrow();
  }
  for (const invalid of [
    { data: "0x01" },
    { data: `${rpc.frames[0].data.slice(0, -2)}aa` },
    { executionGas: undefined },
    { stateGas: "0x00" },
    { flags: "0x40" },
    { target: undefined },
  ])
    expect(() =>
      parseDevnet0Transaction({
        ...rpc,
        frames: [{ ...rpc.frames[0], ...invalid }, ...rpc.frames.slice(1)],
      }),
    ).toThrow();
});

test("binds the confirmed receipt to the sender, payer and transaction ID", () => {
  const tx = parseDevnet0Transaction(rpc);
  for (const invalid of [
    { transactionHash: receipt.blockHash },
    { payer: rpc.frames[2].target },
    { from: rpc.frames[2].target },
    { type: "0x2" },
    { blockHash: null },
    { blockNumber: "0x01" },
    { frameReceipts: undefined },
    { transactionIndex: "0x00" },
    { frameReceipts: receipt.frameReceipts.slice(0, 2) },
    { gasUsed: "0x" },
    { gasUsed: "0x5e09f" },
    { gasUsed: "0x5e0a1" },
    { logs: [] },
  ])
    expect(() =>
      decodeDevnet0Receipt(tx, { ...receipt, ...invalid }),
    ).toThrow();
  expect(() =>
    decodeDevnet0Receipt({ ...tx, nonce: tx.nonce + 1n }, receipt),
  ).toThrow();
});

test("validates frame limits, mandatory successes and logs", () => {
  const tx = parseDevnet0Transaction(rpc);
  for (const invalid of [
    { status: "0x0" },
    { status: "0x2" },
    { status: "0x10000000000000001" },
    { executionGasUsed: "0x5333", gasUsed: "0x5333" },
    { gasUsed: "0x5333" },
    { stateGasUsed: "0x1", gasUsed: "0x5335" },
    { logs: null },
  ])
    expect(() =>
      decodeDevnet0Receipt(tx, {
        ...receipt,
        frameReceipts: [
          { ...receipt.frameReceipts[0], ...invalid },
          ...receipt.frameReceipts.slice(1),
        ],
      }),
    ).toThrow();
  for (const invalid of [
    { removed: true },
    { transactionIndex: "0x2" },
    { transactionHash: receipt.blockHash },
    { data: "0x00" },
    { topics: [] },
  ]) {
    const changed = structuredClone(receipt);
    Object.assign(changed.frameReceipts[2].logs[0], invalid);
    expect(() => decodeDevnet0Receipt(tx, changed)).toThrow();
  }
});

test("reconstructs failed groups from frame statuses even when RPC status is 1", () => {
  const tx = parseDevnet0Transaction(rpc);
  const call = tx.frames[2];
  const group = {
    ...tx,
    frames: [
      ...tx.frames.slice(0, 2),
      { ...call, flags: 4 },
      { ...call, flags: 4 },
      call,
    ],
  };
  const entry = { ...receipt.frameReceipts[2], logs: [] };
  const skipped = {
    ...entry,
    status: "0x2",
    gasUsed: "0x0",
    executionGasUsed: "0x0",
  };
  const result = {
    ...receipt,
    transactionHash: hashDevnet0Transaction(group).txHash,
    // Two more 39-byte call frames add 2 * 39 * 64 to the floor.
    gasUsed: "0x5f420",
    logs: [],
    frameReceipts: [
      ...receipt.frameReceipts.slice(0, 2),
      entry,
      { ...entry, status: "0x0" },
      skipped,
    ],
  };
  expect(
    decodeDevnet0Receipt(group, result)
      .frames.slice(2)
      .map((f) => f.outcome),
  ).toEqual(["rolled-back", "reverted", "skipped"]);
  result.frameReceipts[4] = entry;
  expect(() => decodeDevnet0Receipt(group, result)).toThrow();
});

test("rejects a purported self-payment without a successful payment permission", () => {
  const tx = parseDevnet0Transaction(rpc);
  const executionOnly = {
    ...tx,
    frames: tx.frames.map((f, i) => (i === 1 ? { ...f, flags: 2 } : f)),
  };
  const transactionHash = hashDevnet0Transaction(executionOnly).txHash;
  const altered = structuredClone(receipt);
  altered.transactionHash = transactionHash;
  altered.logs[0].transactionHash = transactionHash;
  altered.frameReceipts[2].logs[0].transactionHash = transactionHash;
  expect(() => decodeDevnet0Receipt(executionOnly, altered)).toThrow();
});

test("matching placeholder block fields cannot establish inclusion", () => {
  const tx = parseDevnet0Transaction(rpc);
  for (const invalid of [
    { blockNumber: "0x0" },
    { blockHash: zeroHash },
    { blockHash: jointDevnet0.genesisHash },
  ]) {
    const changed = structuredClone(receipt);
    for (const item of [
      changed,
      ...changed.logs,
      ...changed.frameReceipts.flatMap((f) => f.logs),
    ])
      Object.assign(item, invalid);
    expect(() => decodeDevnet0Receipt(tx, changed)).toThrow();
  }
});

import batchReceipt from "../fixtures/devnet0/evmcrispr-receipt.json";
import batchTx from "../fixtures/devnet0/evmcrispr-transaction.json";

test("the mined ERC-8286 batch binds from when the client omits sender", () => {
  const tx = parseDevnet0Transaction(batchTx);
  expect(tx.sender).toBe("0xeb0e34d495ddf64c2152206207212c6199963789");
  const { sigHash, txHash } = hashDevnet0Transaction(tx);
  expect(sigHash).toBe(
    "0x61459e03eb1f9cd034f4ed3f83d28c5a7f887da3e6be167a7f07b95bdbd08d48",
  );
  expect(txHash).toBe(
    "0x6c2b725b41f2b12ee3a56fa054c31527b1ae43eed1f8d134d4e058c8bc2a6cb2",
  );
  const included = decodeDevnet0Receipt(tx, batchReceipt);
  expect(included.blockNumber).toBe(50341n);
  expect(included.gasUsed).toBe(397344n);
  expect(included.frames.map((f) => f.outcome)).toEqual(
    Array(4).fill("committed"),
  );
  expect(included.frames.slice(2).map((f) => BigInt(f.logs[0].data))).toEqual([
    7n,
    12n,
  ]);
  for (const malformed of [
    { from: undefined },
    { sender: rpc.from },
    { sender: null },
    { from: rpc.from },
  ]) {
    expect(() =>
      parseDevnet0Transaction({ ...batchTx, ...malformed }),
    ).toThrow();
  }
});
