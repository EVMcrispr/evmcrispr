import { describe, expect, it } from "bun:test";
import {
  assertionAction,
  markCrossChain,
  prepareAssertion,
} from "../../src/onchain/assertion";
import {
  compareInputs,
  comparisonRead,
  compileComparisonInput,
  constOperand,
} from "../../src/onchain/compile";
import { encodeResolve } from "../../src/onchain/core";
import {
  constraint,
  rawParam,
  staticCallParam,
  toWord,
} from "../../src/onchain/erc8211";
import { kindOf } from "../../src/onchain/live";
import { runtimeValue, smartValueParam } from "../../src/onchain/smart";
import { isRuntimeValue } from "../../src/onchain/smart-types";
import type { CompileCtx } from "../../src/onchain/types";
import { NodeType } from "../../src/types/ast";
import { naturalCompare, valueEq, valueKey } from "../../src/utils/compare";
import { Num } from "../../src/utils/Num";
import { address, bytes, named, text, type Value } from "../../src/utils/value";

describe("values told apart whatever shape they come in", () => {
  it("distinguishes numbers below display precision inside a list", () => {
    const tiny = Num(1).div(Num(10n ** 19n));
    expect(tiny.toString()).toBe(Num(0).toString());
    expect(valueEq([tiny], [Num(0)])).toBe(false);
  });

  it("compares lists by every element, and by how many there are", () => {
    expect(valueEq([1n, 2n], [Num(1), 2])).toBe(true);
    expect(valueEq([1n, 2n], [1n, 3n])).toBe(false);
    expect(valueEq([1n], [1n, 2n])).toBe(false);
    expect(valueEq([1n, 2n], [1n])).toBe(false);
    expect(valueEq("0xAb", "0xab")).toBe(true);
    expect(() => valueEq([], "")).toThrow("compare its elements");
  });

  it("takes no number for a text, nor the other way round", () => {
    expect(() => valueEq(1n, "1")).toThrow("@num(...)");
    expect(valueKey(1n)).not.toBe(valueKey("1"));
  });

  it("takes no boolean for its text, nor for a number", () => {
    expect(valueEq(true, true)).toBe(true);
    expect(() => valueEq(true, "true")).toThrow("@bool(...)");
    expect(() => valueEq(true, 1n)).toThrow("cannot compare a boolean");
    expect(valueKey(true)).not.toBe(valueKey("true"));
  });

  it("orders numbers by value and the rest by their text", () => {
    expect([10n, 9n, Num(9.5)].sort(naturalCompare).map(String)).toEqual([
      "9",
      "9.5",
      "10",
    ]);
    expect(["b", "a"].sort(naturalCompare)).toEqual(["a", "b"]);
    expect(naturalCompare("a", "a")).toBe(0);
  });
});

it("uses the same structural identity for equality and set membership", () => {
  const a = { x: [Num(5).withSigned(true), 2n], y: "0xaB" };
  const b = { y: "0xab", x: [5n, Num(2)] };
  expect(valueEq(a, b)).toBe(true);
  expect(valueKey(a)).toBe(valueKey(b));
  expect(valueEq(a, { ...b, y: "0x00ab" })).toBe(false);
  expect(valueKey([1, [2, 3]])).not.toBe(valueKey([[1, 2], 3]));
  expect(valueKey(["a,b"])).not.toBe(valueKey(["a", "b"]));
  expect(valueEq(-1n, 2n ** 256n - 1n)).toBe(false);
  expect(() => valueEq("0x01", 1n)).toThrow("cannot compare");
  expect(() => valueEq(`0x${"00".repeat(32)}`, 0n)).toThrow("cannot compare");
});

it("compares mixed-case addresses without relaxing read target validation", async () => {
  const value = "0xAbCdEf0000000000000000000000000000000000";
  const ctx = {
    interpreters: { interpretNode: async () => value },
  } as unknown as CompileCtx;
  const input = await compileComparisonInput(ctx, {
    type: NodeType.AddressLiteral,
    value,
  });
  expect(input).toEqual(address(value));
  expect(kindOf(constOperand(value))).not.toBe("Address");
});

it("keeps a helper's cross-chain flag when the SDK caller omits hints", async () => {
  const ctx = {
    module: {
      name: "remote",
      context: { modules: [] },
      helpers: {
        "read!": async () => ({
          compile(inner: CompileCtx) {
            markCrossChain(inner);
            return comparisonRead(rawParam("0x"), { type: "uint256" });
          },
        }),
      },
    },
    interpreters: { interpretNode: async () => Num(1) },
  } as unknown as CompileCtx;
  const call = {
    type: NodeType.HelperFunctionExpression,
    module: "remote",
    name: "read!",
    args: [],
  };
  const compiled = await prepareAssertion(ctx, {
    call,
    operator: "==",
    expected: { type: NodeType.NumberLiteral, value: "1" },
  });
  if (typeof compiled === "boolean") throw new Error("expected a live read");
  expect(assertionAction(compiled).crossChain).toBe(true);
});

it("keeps a direct read's ABI width and keeps it out of batch arguments", () => {
  const ctx = { interpreters: {} } as CompileCtx;
  const type = { type: "int24" } as const;
  const param = rawParam("0x");
  const direct: Value = comparisonRead(param, type);
  expect(isRuntimeValue(direct)).toBe(true);
  if (!isRuntimeValue(direct)) throw new Error("expected live read");
  expect(direct.abiType).toEqual(type);
  expect(direct.batchId).toBeNull();
  expect(() => smartValueParam(ctx, type, direct)).toThrow(/batch/);
});

it("checks captured address and boolean words before using them as arguments", () => {
  const core = "0x1111111111111111111111111111111111111111";
  const salt = "0x12";
  const smartState = { plan: { salt }, snapshots: new Map() };
  const ctx = {
    core,
    interpreters: { batchContext: { smartState } },
  } as unknown as CompileCtx;
  for (const [type, max] of [
    ["address", (1n << 160n) - 1n],
    ["bool", 1n],
  ] as const) {
    const data = toWord(max + 1n);
    const arg = runtimeValue(rawParam(data), { type }, salt);
    expect(smartValueParam(ctx, { type }, arg)).toEqual(
      staticCallParam(
        core,
        encodeResolve(rawParam(data, [constraint("Lte", max)])),
      ),
    );
  }
});

it("keeps live leaves and typed data together and checks nested capture scope", async () => {
  const read = runtimeValue(rawParam("0x"), { type: "uint8" }, "0x12");
  const hex = "0x1111111111111111111111111111111111111111";
  const values = [text(hex), [address(hex), bytes(hex), read]];
  const ctx = (salt: string) =>
    ({
      interpreters: { batchContext: { smartState: { plan: { salt } } } },
      module: { bindingsManager: { getBindingValue: () => values } },
    }) as unknown as CompileCtx;
  const variable = { type: NodeType.VariableIdentifier, value: "$x" } as const;
  const input: Value = await compileComparisonInput(ctx("0x12"), variable);
  expect(input).toEqual(values);
  if (!Array.isArray(input) || !Array.isArray(input[1]))
    throw new Error("missing array");
  expect(input[1][2]).toBe(read);
  await expect(compileComparisonInput(ctx("0x34"), variable)).rejects.toThrow(
    /different smart batch/,
  );
});

it("compares stored tuples by field even inside lists in live expressions", () => {
  const ctx = {} as CompileCtx;
  const a = named([Num(1), Num(2)], ["a", "b"]);
  const b = named([Num(2), Num(1)], ["b", "a"]);
  const c = named([Num(1), Num(2)], ["a", "c"]);
  const list = [Num(1), Num(2)];
  for (const other of [b, c, list]) {
    expect(compareInputs(ctx, "Eq", [a], [other])).toEqual(
      constOperand(valueEq([a], [other])),
    );
  }
  expect(() => compareInputs(ctx, "Eq", a, list)).toThrow(/cannot compare/);
});
