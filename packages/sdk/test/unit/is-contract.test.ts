import { expect, it } from "bun:test";
import type { Hex } from "viem";
import { isContract } from "../../src/utils/address-info";
import { sameAddress } from "../../src/utils/addresses";
import { bytes, text, address as typed } from "../../src/utils/value";

const address = `0x${"Ab".repeat(20)}` as const;
const withCode = (code?: Hex) =>
  isContract({ getCode: async () => code }, address);

it("takes an address with code for a contract, unless it only delegates", async () => {
  expect(await withCode("0x6001")).toBe(true);
  expect(await withCode("0x")).toBe(false);
  expect(await withCode()).toBe(false);
  expect(await withCode(`0xef0100${"11".repeat(20)}`)).toBe(false);
});

it("compares addresses however they are written", () => {
  expect(sameAddress(address, address.toLowerCase())).toBe(true);
  expect(sameAddress(address, `0x${"11".repeat(20)}`)).toBe(false);
  expect(sameAddress(undefined, undefined)).toBe(false);
});

it("compares typed and native addresses without accepting typed text or bytes", () => {
  const a = typed(address),
    lower = typed(address.toLowerCase());
  expect(sameAddress(a, lower)).toBe(true);
  expect(sameAddress(a, address)).toBe(true);
  expect(sameAddress(text(address), a)).toBe(false);
  expect(sameAddress(bytes(address), a)).toBe(false);
});
