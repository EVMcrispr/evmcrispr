import { expect, it } from "bun:test";
import { rawParam } from "../../src/onchain/erc8211";
import { runtimeValue } from "../../src/onchain/smart";
import type { Live } from "../../src/onchain/smart-types";
import { Num } from "../../src/utils/Num";
import { stringValue } from "../../src/utils/stringValue";
import {
  address,
  type Bool,
  type Data,
  dataOf,
  tupleNames,
  type Value,
} from "../../src/utils/value";

it("keeps the interpreter's kind even when the spelling is ambiguous", () => {
  const hex = `0x${"12".repeat(20)}` as const;
  expect(dataOf(stringValue("String", "0x01"))).toEqual({
    kind: "Text",
    value: "0x01",
  });
  expect(dataOf(stringValue("String", hex))).toEqual({
    kind: "Text",
    value: hex,
  });
  expect(dataOf(stringValue("Bytes", hex))).toEqual({
    kind: "Bytes",
    value: hex,
  });
  expect(dataOf(hex)).toEqual(address(hex));
  expect(dataOf("0x2")).toEqual({ kind: "Bytes", value: "0x2" });
});

it("normalizes integers at every depth and keeps tuple names in order", () => {
  const scaled = Num.fromScaled(-3n, 10n, true);
  const result = dataOf({ z: [1, [2n, scaled]], a: false });
  if (!Array.isArray(result)) throw new Error("expected a tuple");
  expect(tupleNames(result)).toEqual(["z", "a"]);
  expect(result).toEqual([[Num(1), [Num(2), scaled]], false]);
  expect(() => dataOf([Number.MAX_SAFE_INTEGER + 1])).toThrow();
  expect(() => dataOf([null])).toThrow();
});

it("accepts live leaves in an expression and refuses them in resolved data", () => {
  const live: Live<Bool> = runtimeValue(
    rawParam("0x"),
    { type: "bool" },
    "0x01",
  );
  const amount: Live<Num> = runtimeValue(
    rawParam("0x"),
    { type: "uint256" },
    "0x01",
  );
  const matrix: Live<Num[][]> = runtimeValue(
    rawParam("0x"),
    { type: "uint24[2][]" },
    "0x01",
  );
  const mixed: Value = [Num(1), [live, amount, matrix]];
  // @ts-expect-error a boolean source cannot supply a number
  const _wrong: Num | Live<Num> = live;
  // @ts-expect-error live leaves are forbidden at any depth
  const unresolved: Data = mixed;
  expect(live.kind).toBe("runtime-value");
  expect(() => dataOf(unresolved)).toThrow(/live/);
});

it("keeps typed leaves and tuple fields through repeated conversion", () => {
  const tuple = dataOf({ kind: "Text", value: stringValue("String", "0x01") });
  if (!Array.isArray(tuple)) throw new Error("expected a tuple");
  const converted = dataOf(tuple);
  expect(converted).toEqual(tuple);
  if (!Array.isArray(converted)) throw new Error("expected a tuple");
  expect(tupleNames(converted)).toEqual(["kind", "value"]);
});

it("derives the operand from the declared result even across a JS call", () => {
  const param = rawParam("0x");
  const other = {
    kind: "call",
    param,
    cat: "Bool",
    abiType: { type: "bool" },
  } as const;
  // @ts-expect-error a caller cannot override the declared result with a different source
  const live = runtimeValue(param, { type: "uint256" }, "0x01", other);
  expect(live.operand.cat).toBe("Uint");
  expect(live.operand.abiType).toEqual({ type: "uint256" });
});

it("accepts a tuple whose kind field happens to be the smart plan tag", () => {
  const tuple = dataOf({ kind: "runtime-value", value: 7n });
  expect(tuple).toEqual([{ kind: "Text", value: "runtime-value" }, Num(7)]);
});
