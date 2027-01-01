import { expect, it } from "bun:test";
import type { Action, TransactionAction } from "@evmcrispr/sdk";
import { layoutFrames } from "../../src/layout";

const sender = "0x1111111111111111111111111111111111111111";
const to = "0x2222222222222222222222222222222222222222";
const base = { sender, chainId: 31337, gas: 90000n } as const;
const lay = (actions: Action[]) =>
  layoutFrames({
    ...base,
    actions,
    lines: new WeakMap(actions.map((a) => [a, 8])),
  });

it("preserves sender targets, source lines and per-call gas", () => {
  expect(lay([{ to: sender }, { to, gas: 77000n }])).toMatchObject([
    { target: null, mode: "sender", line: 8, gas: 90000n, stateGas: 200000n },
    { target: to, mode: "sender", line: 8, gas: 77000n, stateGas: 200000n },
  ]);
});

it("refuses a call or batch with a different sender or chain", () => {
  expect(() => lay([{ to, from: to }])).toThrow(/sender/);
  expect(() => lay([{ to, chainId: 1 }])).toThrow(/chain/);
  expect(() =>
    lay([{ type: "batched", from: sender, chainId: 1, actions: [{ to }] }]),
  ).toThrow(/chain/);
});

it("refuses non-calls, deployments, read-only calls and missing source lines", () => {
  expect(() => lay([{ type: "rpc", method: "x", params: [] }])).toThrow(/rpc/);
  expect(() =>
    lay([{ data: "0x6000", value: 0n } as TransactionAction]),
  ).toThrow(/no recipient/);
  expect(() => lay([{ to, readOnly: true }])).toThrow(/read-only/);
  expect(() =>
    layoutFrames({ ...base, actions: [{ to }], lines: new WeakMap() }),
  ).toThrow(/script line/);
});

it("refuses relay, delegatecall and transaction-specific fields, even in a batch", () => {
  for (const extra of [
    { rpcUrl: "https://rpc.invalid" },
    { operation: 1 as const },
    { nonce: 0 },
    { maxFeePerGas: 0n },
    { maxPriorityFeePerGas: 0n },
  ]) {
    const call: TransactionAction = { to, ...extra };
    expect(() => lay([call])).toThrow(/Unsupported/);
    expect(() =>
      lay([{ type: "batched", from: sender, chainId: 31337, actions: [call] }]),
    ).toThrow(/Unsupported/);
  }
});
