import { expect, test } from "bun:test";
import { type Address, custom, getAddress, getContractAddress } from "viem";
import { Module } from "../../src/Module";
import type { ModuleContext } from "../../src/types";

const creator = "0x000000000000000000000000000000000000bEEF";
const predicted = (nonce: bigint) =>
  getContractAddress({ from: creator, nonce });
class Fixture extends Module {
  constructor() {
    super({ name: "fixture", commands: {}, helpers: {} }, {
      nonces: {},
      getChainId: async () => 1,
      getClient: async () => ({ getTransactionCount: async () => 2 }),
      getTransport: (chainId: number) =>
        custom({
          request: async ({ method }: { method: string }) => {
            if (chainId !== 100 || method !== "eth_getTransactionCount")
              throw new Error("unexpected RPC");
            return "0x9";
          },
        }),
    } as unknown as ModuleContext);
  }
}

test("a CREATE reservation belongs to the address in every casing", async () => {
  const mod = new Fixture();
  expect(await mod.reserveNextAddress(getAddress(creator))).toBe(predicted(2n));
  expect(await mod.predictNextAddress(creator.toLowerCase() as Address)).toBe(
    predicted(3n),
  );
  expect(await mod.reserveNextAddress(creator.toLowerCase() as Address)).toBe(
    predicted(3n),
  );
  expect(await mod.predictNextAddress(creator)).toBe(predicted(4n));
});

test("prediction and reservation read the requested chain's nonce", async () => {
  const mod = new Fixture();
  expect(await mod.predictNextAddress(creator, 1, 100)).toBe(predicted(10n));
  expect(await mod.reserveNextAddress(creator, { chainId: 100 })).toBe(
    predicted(9n),
  );
  expect(await mod.predictNextAddress(creator)).toBe(predicted(2n));
});

test("a rounded override cannot corrupt later CREATE predictions", async () => {
  const mod = new Fixture();
  await expect(
    mod.reserveNextAddress(creator, { nonce: 9007199254740993n }),
  ).rejects.toThrow("nonce");
  expect(await mod.predictNextAddress(creator)).toBe(predicted(2n));
  await expect(
    mod.predictNextAddress(creator, Number.MAX_SAFE_INTEGER),
  ).rejects.toThrow("nonce");
});
