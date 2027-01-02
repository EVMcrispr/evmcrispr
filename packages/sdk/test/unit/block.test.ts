import { describe, expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import type { Action, BatchContext, NodesInterpreters } from "../../src/types";
import { asCalls, collectBlock } from "../../src/utils/block";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const call = { to: B, data: "0x" } as const;

/** Runs a block that returns `actions`, and tells what it ran with. */
const run = async (
  actions: Action[] | undefined,
  around?: BatchContext,
  sender?: typeof B,
) => {
  let current: string | undefined = A;
  const seen = {} as { batch: BatchContext; sender?: string };
  const module = {
    getChainId: async () => 1,
    getSender: async () => current,
    context: {
      setSender: (to: string) => {
        current = to;
      },
    },
  } as unknown as Module;
  const interpreters = {
    batchContext: around,
    interpretNode: async (
      _: unknown,
      options: { batchContext: BatchContext },
    ) => {
      seen.batch = options.batchContext;
      seen.sender = current;
      return actions;
    },
  } as unknown as NodesInterpreters;
  const result = await collectBlock(module, {} as never, interpreters, {
    name: "propose",
    sender,
  });
  return { result, seen, after: current };
};

describe("a block whose calls its command sends", () => {
  it("checks each transaction against the account and chain that execute the block", async () => {
    const valid = { ...call, from: B, chainId: 1 } as const;
    expect((await run([valid], undefined, B)).result).toEqual([valid]);
    await expect(run([call, valid])).rejects.toThrow("sender");
    await expect(run([{ ...call, chainId: 10 }])).rejects.toThrow("chain");
    for (const extra of [
      { nonce: 0 },
      { gas: 0n },
      { maxFeePerGas: 0n },
      { maxPriorityFeePerGas: 0n },
      { rpcUrl: "https://example.org" },
    ])
      await expect(run([{ ...call, ...extra }])).rejects.toThrow("per-call");
  });

  it("runs as the account that makes them, and only inside the block", async () => {
    const { seen, after } = await run([call], undefined, B);
    expect(seen.sender).toBe(B);
    expect(after).toBe(A);
    expect((await run([call])).seen.sender).toBe(A);
  });

  it("knows of the actions a batch around it already holds", async () => {
    for (const hasActions of [true, false])
      expect(
        (await run([call], { name: "batch", hasActions })).seen.batch,
      ).toMatchObject({ name: "propose", hasActions });
    expect((await run([call])).seen.batch.hasActions).toBe(false);
  });

  it("takes transactions only, and may be empty", async () => {
    expect((await run(undefined)).result).toEqual([]);
    await expect(
      run([call, { type: "terminal", command: "print" } as unknown as Action]),
    ).rejects.toThrow("can't use non-transaction actions inside a propose");
  });
});

describe("actions as plain calls", () => {
  it("gives each a value and data", () => {
    expect(asCalls([{ to: B }], "propose")).toEqual([
      { to: B, value: 0n, data: "0x" },
    ]);
  });

  it("refuses what a plain call would silently change", () => {
    expect(() => asCalls([{ data: "0x60" }], "propose")).toThrow(
      "can't deploy contracts inside a propose",
    );
    expect(() => asCalls([{ ...call, operation: 1 }], "propose")).toThrow(
      "can't use delegatecall actions inside a propose",
    );
  });
});
