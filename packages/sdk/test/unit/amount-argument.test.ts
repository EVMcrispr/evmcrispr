import { describe, expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import { approvalsFor, skipsApproval } from "../../src/onchain/approvals";
import { parseAmount, parseAmountOrMax } from "../../src/onchain/smart-amounts";
import { Num } from "../../src/utils/Num";
import { createOffchainOverlay } from "../../src/utils/offchain";
import { text } from "../../src/utils/value";

describe("an amount argument", () => {
  it("is base units, or everything there is where `max` is taken", () => {
    expect(parseAmount("100")).toBe(100n);
    expect(parseAmountOrMax("1000")).toBe(1000n);
    expect(parseAmountOrMax("max")).toBe("max");
  });

  it("fits one uint256 before requesting a quote or approval", () => {
    const overflow = 1n << 256n;
    for (const parse of [parseAmount, parseAmountOrMax]) {
      expect(parse(Num.fromBigInt(overflow - 1n))).toBe(overflow - 1n);
      expect(() => parse(overflow.toString())).toThrow(
        "<amount> must fit in a uint256",
      );
    }
  });

  it("says what it takes, by the name it was given", () => {
    expect(() => parseAmountOrMax("everything")).toThrow(
      "<amount> must be a number or the keyword `max`, got everything",
    );
    expect(() => parseAmount("max", undefined, "--expiry")).toThrow(
      "--expiry must be a number, got max",
    );
    for (const parse of [parseAmount, parseAmountOrMax])
      for (const none of ["0", "-1"])
        expect(() => parse(none)).toThrow("<amount> must be greater than zero");
  });
});

describe("the approvals a command adds", () => {
  const token = "0x1111111111111111111111111111111111111111";
  const owner = "0x2222222222222222222222222222222222222222";
  const module = {
    getClient: async () => ({ readContract: async () => 0n }),
    getChainId: async () => 1,
    context: { offchain: createOffchainOverlay() },
  } as unknown as Module;
  const needed = { token, owner, spender: owner, amount: 5n } as const;

  it("adds one when the allowance falls short", async () => {
    expect(await approvalsFor(module, needed, {})).toHaveLength(1);
  });

  it("adds none for the native token, without a spender, or with --no-approve", async () => {
    const native = "0x0000000000000000000000000000000000000000";
    expect(
      await approvalsFor(module, { ...needed, token: native }, {}),
    ).toEqual([]);
    expect(
      await approvalsFor(module, { ...needed, spender: undefined }, {}),
    ).toEqual([]);
    expect(await approvalsFor(module, needed, { "no-approve": true })).toEqual(
      [],
    );
    expect(skipsApproval({ "no-approve": "false" })).toBe(false);
  });
});

it("cuts the decimals of a number, and refuses a text with any", () => {
  expect(parseAmount(Num("1000000.1"))).toBe(1000000n);
  expect(parseAmount(Num("2.5"))).toBe(2n);
  expect(() => parseAmount("2.5")).toThrow("must be a whole number, got 2.5");
  expect(parseAmount(text("25"))).toBe(25n);
  for (const parse of [parseAmount, parseAmountOrMax])
    expect(() => parse(text("2.5"))).toThrow("must be a whole number, got 2.5");
});
