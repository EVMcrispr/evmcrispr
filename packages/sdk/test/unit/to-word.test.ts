import { expect, it } from "bun:test";
import { toWord } from "../../src/onchain/erc8211";

it("writes a number as a word, and refuses one that does not fit", () => {
  expect(toWord(2n ** 256n - 1n)).toBe(`0x${"f".repeat(64)}`);
  expect(toWord(-1n)).toBe(`0x${"f".repeat(64)}`);
  expect(toWord(-(2n ** 255n))).toBe(`0x8${"0".repeat(63)}`);
  expect(() => toWord(2n ** 256n)).toThrow("does not fit uint256");
  expect(() => toWord(-(2n ** 255n) - 1n)).toThrow("does not fit int256");
});
