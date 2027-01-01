import { expect, test } from "bun:test";
import {
  devnet0Request,
  hashDevnet0Transaction,
  jointDevnet0,
  type ProofFrameReceipt,
  parseDevnet0Transaction,
  reviewDevnet0Transaction,
} from "@evmcrispr/viem-frames";
import { type Hex, padHex, zeroHash } from "viem";
import record from "../../../../packages/viem-frames/test/fixtures/devnet0/evmcrispr-transaction.json";
import * as host from "../../src";
import {
  deliverFixture,
  type FixtureTransport,
  fixtureOperations,
  lookupFixture,
} from "../../src/fixture-delivery";

const tx = parseDevnet0Transaction(record);
const review = reviewDevnet0Transaction(devnet0Request(tx));
const { txHash, serialized } = hashDevnet0Transaction(tx);
const context = {
  format: "devnet0-local",
  chainId: 705632405,
  genesisHash: padHex("0x01"),
  payer: tx.sender,
  txHash,
} as const;
const operations = () => fixtureOperations(review);
const receipt: ProofFrameReceipt = {
  transactionHash: txHash,
  payer: tx.sender,
  frames: [1, 1, 1, 0].map((status, i) => ({
    status: status as 0 | 1,
    gasUsed: { execution: i === 0 ? 21300n : 3000n, state: 0n },
    logs: [],
  })),
};
function fixture() {
  const dispatched: Hex[] = [];
  const states: string[] = [];
  const ctrl = new AbortController();
  const transport: FixtureTransport = {
    maxRetries: 1,
    async send(raw) {
      dispatched.push(raw);
      return txHash;
    },
    async wait() {
      return dispatched.length === 1
        ? "dropped"
        : { receipt, operations: operations() };
    },
  };
  let checks = 0;
  const run = () =>
    deliverFixture(transport, context, review, serialized, {
      signal: ctrl.signal,
      beforeSend: async () => {
        checks++;
      },
      notify: (s) => states.push(s.state),
    });
  return { run, ctrl, transport, states, dispatched, checks: () => checks };
}
test("a confirmed fixture drop revalidates and retries the same envelope once", async () => {
  const f = fixture();
  const result = await f.run();
  expect(f.dispatched).toEqual([serialized, serialized]);
  expect(f.checks()).toBe(2);
  expect(f.states).toEqual([
    "submitting",
    "accepted",
    "dropped",
    "submitting",
    "accepted",
    "included",
  ]);
  expect(result.frames.map((frame) => frame.outcome)).toEqual([
    "committed",
    "committed",
    "rolled-back",
    "reverted",
  ]);
});
test("no retry on pending, timeout, lost acknowledgement, cancellation, mismatch or conflicting operations", async () => {
  for (const kind of [
    "pending",
    "timeout",
    "lost",
    "cancel",
    "mismatch",
    "conflict",
  ]) {
    const f = fixture();
    const send = f.transport.send;
    f.transport.send = async (...args) => {
      await send(...args);
      if (kind === "lost") throw Error("secret");
      if (kind === "cancel") f.ctrl.abort();
      return kind === "mismatch" ? zeroHash : txHash;
    };
    f.transport.wait = async () => {
      if (kind === "timeout") throw Error("secret");
      if (kind === "conflict")
        return {
          receipt,
          operations: operations().map((op) => ({ ...op, flags: 0 })),
        };
      return "pending";
    };
    await expect(f.run()).rejects.toThrow();
    expect(f.dispatched).toHaveLength(1);
    expect(f.states).toEqual(
      kind === "lost" || kind === "mismatch"
        ? ["submitting"]
        : kind === "timeout" || kind === "pending"
          ? ["submitting", "accepted", "pending"]
          : ["submitting", "accepted"],
    );
  }
});
test("a second drop is terminal", async () => {
  const f = fixture();
  f.transport.wait = async () => "dropped";
  await expect(f.run()).rejects.toThrow();
  expect(f.dispatched).toHaveLength(2);
});

const key = padHex("0x0123", { size: 36 });
const config = {
  format: "devnet0-local",
  deployment: {
    chainId: jointDevnet0.chainId,
    genesisHash: context.genesisHash,
  },
  rpcUrl: "http://127.0.0.1:1234",
  publicKey: key,
} as const;
test("require exact local fixture capabilities and a matching test signer", () => {
  const unavailable = async () => {
    throw Error("unexpected access");
  };
  const adapter = {
    config,
    signer: { publicKey: key, sign: unavailable, verify: unavailable },
    send: unavailable,
    wait: unavailable,
    openFork: unavailable,
  };
  const created = host.createFrameHost(adapter);
  expect(created.config).toEqual(config);
  expect(() => created.approve({} as never, txHash)).toThrow();
  expect(() => host.createFrameHost({ ...adapter, maxRetries: 2 })).toThrow();
  expect(() =>
    host.createFrameHost({
      ...adapter,
      signer: { ...adapter.signer, publicKey: zeroHash },
    }),
  ).toThrow();
  expect(() =>
    host.frameReader({ ...config, rpcUrl: "https://example.org" }),
  ).toThrow();
});
test("status checks context and network without signer or stored operations", async () => {
  let reads = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { id, method } = (await req.json()) as {
        id: number;
        method: string;
      };
      const result =
        method === "eth_chainId"
          ? "0x2a0f1895"
          : { number: "0x0", hash: context.genesisHash };
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  });
  try {
    const adapter = {
      config: { ...config, rpcUrl: server.url.origin },
      wait: async () => {
        reads++;
        return "pending" as const;
      },
    };
    const lookup = {
      ...context,
      payer: host.devnet0FrameAccount({ publicKey: key }).account,
    };
    expect((await host.recoverFrame(adapter, lookup)).state).toBe("pending");
    for (const bad of [
      { payer: context.payer },
      { operations: [] },
      { txHash: zeroHash },
      { genesisHash: zeroHash },
      { chainId: 31337 },
      { format: undefined },
    ]) {
      await expect(
        host.recoverFrame(adapter, { ...lookup, ...bad } as typeof lookup),
      ).rejects.toThrow();
    }
    expect(reads).toBe(1);
  } finally {
    server.stop(true);
  }
});

test("read-only recovery rejects malformed operation metadata even when an entry looks successful", async () => {
  for (const [index, patch] of [
    [0, { target: context.payer }],
    [1, { target: key.slice(0, 42) }],
    [1, { valueWei: 1n }],
    [2, { executionGas: undefined }],
    [2, { executionGas: 1n << 63n }],
    [
      2,
      {
        executionGas:
          (1n << 24n) -
          operations().reduce(
            (sum, op, i) => sum + (i === 2 ? 0n : op.executionGas),
            1n,
          ),
      },
    ],
    [2, { stateGas: (1n << 64n) - 1n }],
    [3, { stateGas: -1n }],
    [3, { valueWei: 1n << 256n }],
  ] as const) {
    const altered = operations().map((op, i) =>
      i === index ? { ...op, ...patch } : op,
    );
    const wait = async () => ({
      operations: altered as ReturnType<typeof operations>,
      receipt,
    });
    await expect(lookupFixture({ wait }, context)).rejects.toThrow();
  }
});

test("recovery rejects a synthetic receipt larger than a Devnet 0 envelope", async () => {
  const extra = Array(61).fill({ ...operations()[3], valueWei: 0n });
  const wait = async () => ({
    operations: [...operations(), ...extra],
    receipt: {
      ...receipt,
      frames: [...receipt.frames, ...Array(61).fill(receipt.frames[3])],
    },
  });
  await expect(lookupFixture({ wait }, context)).rejects.toThrow();
});

test("a corrupt stored receipt fails lookup", async () => {
  const f = fixture();
  f.transport.wait = async () => JSON.parse("{");
  await expect(f.run()).rejects.toThrow();
  expect(f.states).toEqual(["submitting", "accepted"]);
});
