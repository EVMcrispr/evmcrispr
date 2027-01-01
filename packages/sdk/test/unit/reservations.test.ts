import { describe, expect, it } from "bun:test";
import type { Address } from "viem";
import { decodeFunctionData, erc20Abi } from "viem";
import type { Module } from "../../src/Module";
import {
  buildApprovalActions,
  releaseAllowance,
  reserveAllowance,
  reservedAllowance,
  withoutReservations,
} from "../../src/onchain/approvals";
import type { TransactionAction } from "../../src/types";
import { createOffchainOverlay } from "../../src/utils/offchain";

const TOKEN: Address = "0x1111111111111111111111111111111111111111";
const OWNER: Address = "0x2222222222222222222222222222222222222222";
const SPENDER: Address = "0x3333333333333333333333333333333333333333";
const OTHER: Address = "0x4444444444444444444444444444444444444444";
const key = { token: TOKEN, owner: OWNER, spender: SPENDER };

/** A run on a chain where SPENDER may take `allowance`. */
function run(allowance: bigint) {
  const offchain = createOffchainOverlay();
  let chainId = 1;
  let timestamp = 1000n;
  const module = {
    getChainId: async () => chainId,
    getClient: async () => ({
      readContract: async () => allowance,
      getBlock: async () => ({ timestamp }),
      multicall: async () => [
        { status: "success", result: true },
        { status: "success", result: true },
      ],
    }),
    context: { offchain },
  } as unknown as Module;
  return {
    module,
    offchain,
    at: (time: bigint) => {
      timestamp = time;
    },
    switchTo: (id: number) => {
      chainId = id;
    },
    approved: async (needed: bigint, mode?: "exact") =>
      (
        (await buildApprovalActions(
          module,
          TOKEN,
          OWNER,
          SPENDER,
          needed,
          mode,
        )) as TransactionAction[]
      ).map(
        ({ data }) =>
          decodeFunctionData({ abi: erc20Abi, data: data! }).args![1] as bigint,
      ),
  };
}

describe("what open orders may still spend of an allowance", () => {
  it("is of its own chain, wherever the script is when it ends", async () => {
    const { module, switchTo, approved } = run(0n);
    await reserveAllowance(module, key, "first", 100n);
    switchTo(10);
    await releaseAllowance(module, { ...key, chainId: 1 }, "first");
    switchTo(1);
    expect(await approved(200n)).toEqual([200n]);
  });

  it("is added to what the next spend needs", async () => {
    const { module, approved } = run(250n);
    expect(await approved(100n)).toEqual([]);
    await reserveAllowance(module, key, "first", 100n);
    expect(await approved(200n)).toEqual([300n]);
  });

  it("needs no approval when the allowance covers them all", async () => {
    const { module, approved } = run(400n);
    await reserveAllowance(module, key, "first", 100n);
    expect(await approved(200n)).toEqual([]);
  });

  it("counts an order once, however often it is told of", async () => {
    const { module } = run(0n);
    await reserveAllowance(module, key, "first", 100n);
    await reserveAllowance(module, key, "first", 100n);
    await reserveAllowance(module, key, "second", 20n);
    expect(await reservedAllowance(module, key)).toBe(120n);
  });

  it("is of one chain, token, owner and spender", async () => {
    const { module, switchTo } = run(0n);
    await reserveAllowance(module, key, "first", 100n);
    for (const field of ["token", "owner", "spender"])
      expect(await reservedAllowance(module, { ...key, [field]: OTHER })).toBe(
        0n,
      );
    switchTo(10);
    expect(await reservedAllowance(module, key)).toBe(0n);
  });

  it("is let go by order, which approves nothing", async () => {
    const { module, approved } = run(250n);
    await reserveAllowance(module, key, "first", 100n);
    await reserveAllowance(module, key, "second", 50n);
    await releaseAllowance(module, key, "first");
    await releaseAllowance(module, key, "unknown");
    expect(await reservedAllowance(module, key)).toBe(50n);
    expect(await approved(200n)).toEqual([]);
  });

  it("is inherited by a fork, and changed there for itself", async () => {
    const { module, offchain } = run(0n);
    await reserveAllowance(module, key, "first", 100n);
    await reserveAllowance(module, key, "second", 200n);
    const leaveFork = offchain.checkpoint();
    await releaseAllowance(module, key, "first");
    expect(await reservedAllowance(module, key)).toBe(200n);
    leaveFork();
    expect(await reservedAllowance(module, key)).toBe(300n);
  });

  it("ends with the order's validity", async () => {
    const { module, at } = run(0n);
    await reserveAllowance(module, key, "first", 100n, 2000n);
    at(2000n);
    expect(await reservedAllowance(module, key)).toBe(100n);
    at(2001n);
    expect(await reservedAllowance(module, key)).toBe(0n);
  });

  it("is not taken by what is only proposed, also when that fails", async () => {
    const { module } = run(0n);
    await reserveAllowance(module, key, "first", 100n);
    const inside = await withoutReservations(module, async () => {
      await reserveAllowance(module, key, "second", 200n);
      await releaseAllowance(module, key, "first");
      return reservedAllowance(module, key);
    });
    expect(inside).toBe(200n);
    expect(await reservedAllowance(module, key)).toBe(100n);
    await withoutReservations(module, async () => {
      await reserveAllowance(module, key, "third", 1n);
      throw new Error("refused");
    }).catch(() => {});
    expect(await reservedAllowance(module, key)).toBe(100n);
  });

  it("leaves an exact allowance as it was asked for", async () => {
    const { module, approved } = run(0n);
    await reserveAllowance(module, key, "first", 100n);
    expect(await approved(200n, "exact")).toEqual([200n]);
  });

  it("approves nothing after an order whose amount only the chain knows", async () => {
    const { module, approved } = run(0n);
    await reserveAllowance(module, key, "max");
    await expect(approved(5n)).rejects.toThrow("known only once");
    expect(await reservedAllowance(module, { ...key, owner: OTHER })).toBe(0n);
    await reserveAllowance(module, key, "max", 7n);
    expect(await reservedAllowance(module, key)).toBe(7n);
  });
});
