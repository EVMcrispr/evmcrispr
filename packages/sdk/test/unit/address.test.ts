import { expect, it } from "bun:test";
import { encodeAbiParameters, type Address as ViemAddress } from "viem";
import { readTarget } from "../../src/onchain/reads";
import type { CompileCtx } from "../../src/onchain/types";
import { NodeType } from "../../src/types";
import { abiBindingKey } from "../../src/utils/abis";
import { fetchAddressTransactions } from "../../src/utils/address-transactions";
import { AddressMap, AddressSet, sameAddress } from "../../src/utils/addresses";
import { valueEq, valueKey } from "../../src/utils/compare";
import { coerceAbiArgs, encodeAction } from "../../src/utils/encoders";
import { fetchTokenHoldings } from "../../src/utils/token-holdings";
import { address, bytes, hostValue, text } from "../../src/utils/value";

const lower = "0xded166f3222bef8621b6cbce21b6ef95bed16442";
const checksum = "0xDEd166f3222bEf8621B6CBce21b6Ef95BeD16442";
const typo = "0xDed166f3222bEf8621B6CBce21b6Ef95BeD16442";
it("rejects negative and fractional history limits before contacting an explorer", async () => {
  for (const limit of [-1, 0.5])
    await expect(
      fetchAddressTransactions(99999999, lower, limit),
    ).rejects.toThrow("nonnegative integer");
  expect(await fetchAddressTransactions(99999999, lower, 0)).toEqual([]);
});

it("preserves spelling while exposing a case-independent key and EIP-55 display", () => {
  const a = address(lower),
    b = address(checksum);
  expect(a.value).toBe(lower);
  expect(JSON.parse(JSON.stringify(a))).toEqual({
    kind: "Address",
    value: lower,
  });
  expect(String(a)).toBe(lower);
  expect(hostValue(b)).toBe(checksum);
  expect(a.checksum).toBe(checksum);
  expect(b.key).toBe(lower);
  expect(a.equals(b)).toBe(true);
  expect(b.equals(lower)).toBe(true);
  expect(a.equals(address("0x0000000000000000000000000000000000000000"))).toBe(
    false,
  );
  expect(valueEq(a, b)).toBe(true);
  expect(valueKey(a)).toBe(valueKey(b));
  expect(valueKey(a)).not.toBe(valueKey(bytes(lower)));
  expect(sameAddress(a, text(lower))).toBe(false);
  expect(sameAddress("slug", "SLUG")).toBe(false);
  expect(() => address(lower.slice(2))).toThrow();
  expect(() => address(`${lower}00`)).toThrow();
  expect(() => address(`0x${"zz".repeat(20)}`)).toThrow();
});
it("checks original case before formatting or encoding but compares by identity", async () => {
  const a = address(typo);
  expect(a.equals(address(lower))).toBe(true);
  expect(() => a.checksum).toThrow(/checksum/i);
  const inputs = [{ type: "address" }] as const;
  expect(() => coerceAbiArgs(inputs, [a], "test")).toThrow();
  for (const input of [address(lower), address(checksum)]) {
    const args = coerceAbiArgs(inputs, [input], "test");
    expect(encodeAbiParameters(inputs, args as [ViemAddress])).toBe(
      `0x${"0".repeat(24)}${lower.slice(2)}`,
    );
  }
  const ctx = {
    interpreters: { interpretNode: async () => typo },
  } as unknown as CompileCtx;
  await expect(
    readTarget(ctx, "balance!", { type: NodeType.AddressLiteral, value: typo }),
  ).rejects.toThrow(/address|checksum/i);
});
it("validates the original spelling before a target resolver can change it", async () => {
  const ctx = {
    interpreters: { interpretNode: async () => typo },
  } as unknown as CompileCtx;
  const target = { type: NodeType.AddressLiteral, value: typo } as const;
  await expect(
    readTarget(ctx, "balance!", target, () => checksum),
  ).rejects.toThrow(/address|checksum/i);
});
it("checks fixed senders and targets without rewriting action addresses", () => {
  expect(() => encodeAction(typo, "f()", [])).toThrow(/address|checksum/i);
  expect(() => encodeAction(lower, "f()", [], { from: typo })).toThrow(
    /address|checksum/i,
  );
  expect(encodeAction(lower, "f()", [], { from: checksum })).toMatchObject({
    to: lower,
    from: checksum,
  });
});
it("uses the same key for every map, set and cache operation", () => {
  const a = address(checksum);
  const map = new AddressMap<number>([
    [a, 1],
    [lower, 2],
  ]);
  const set = new AddressSet([a, lower]);
  expect([...map]).toEqual([[lower, 2]]);
  expect([...set]).toEqual([lower]);
  expect(map.has(a)).toBe(true);
  expect(map.get(checksum)).toBe(2);
  expect(set.has(a)).toBe(true);
  expect(map.delete(checksum)).toBe(true);
  expect(set.delete(a)).toBe(true);
  expect(map.size).toBe(0);
  expect(set.size).toBe(0);
  expect(map.set(checksum, 3).delete(a)).toBe(true);
  expect(set.add(checksum).delete(lower)).toBe(true);
  expect(abiBindingKey(1, checksum)).toBe(`1:${lower}`);
  expect(abiBindingKey(1, lower)).not.toBe(abiBindingKey(10, lower));
});

it("validates the original spelling on explorer lookups before reading the cache", async () => {
  const unknownChain = 123456789;
  await fetchTokenHoldings(unknownChain, lower);
  await expect(fetchTokenHoldings(unknownChain, typo)).rejects.toThrow(
    /checksum/i,
  );
  await expect(fetchAddressTransactions(unknownChain, typo)).rejects.toThrow(
    /checksum/i,
  );
});
