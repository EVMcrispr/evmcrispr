import { describe, expect, test } from "bun:test";
import { encodeFunctionData, parseAbi, parseAbiParameters } from "viem";
import { constOperand, operandNode } from "../../src/onchain/compile";
import { rawParam, staticCallParam } from "../../src/onchain/erc8211";
import { kindOf, liveRead } from "../../src/onchain/live";
import { callReadOperand, readTarget } from "../../src/onchain/reads";
import { smartValueParam } from "../../src/onchain/smart";
import type { CompileCtx } from "../../src/onchain/types";
import { firstWordOf } from "../../src/onchain/unchecked-words";
import { abiResult } from "../../src/utils/abiNumbers";
import { isSignedInteger } from "../../src/utils/checkedArithmetic";
import { categoryOf, valueEq, valueKey } from "../../src/utils/compare";
import {
  coerceAbiValue,
  encodeAction,
  wholeBytes,
} from "../../src/utils/encoders";
import { Num } from "../../src/utils/Num";
import { conformToAbi } from "../../src/utils/paramTypes";
import { bytes, hostValue, tupleNames } from "../../src/utils/value";

describe("ABI numeric boundaries", () => {
  const account = "0x0000000000000000000000000000000000000001";
  test("requires a uint256 value even when an argument is live", () => {
    const live = liveRead(rawParam("0x"), { type: "uint256" });
    for (const value of [-1n, 1n << 256n])
      for (const param of [1n, live])
        expect(() =>
          encodeAction(account, "f(uint256)", [param], { value }),
        ).toThrow("uint256");
    const value = (1n << 256n) - 1n;
    expect(encodeAction(account, "f()", [], { value }).value).toBe(value);
  });

  test("recognizes function as a keyword only when separate from the name", () => {
    expect(encodeAction(account, "functionCall()", [])).toEqual(
      encodeAction(account, "function functionCall()", []),
    );
  });

  test("never picks a different overload just because it comes first", () => {
    const abi = parseAbi([
      "function pay(uint8)",
      "function pay(uint256)",
      "function pay()",
    ]);
    for (const functions of [abi, abi.toReversed()]) {
      expect(() =>
        encodeAction(account, "pay", [2n], { abi: functions }),
      ).toThrow("overloaded");
      expect(
        encodeAction(account, "pay(uint256)", [2n], { abi: functions }),
      ).toEqual(encodeAction(account, "pay(uint256)", [2n]));
      expect(encodeAction(account, "pay", [], { abi: functions })).toEqual(
        encodeAction(account, "pay()", []),
      );
    }
    expect(() => encodeAction(account, "unknown", [], { abi })).toThrow(
      "unknown",
    );
  });

  test("whole bytes require both valid hex and complete pairs of digits", () => {
    for (const invalid of ["1234", "0xzz", "0xabc"])
      expect(() => wholeBytes(invalid)).toThrow("whole bytes");
    for (const valid of ["0x", "0x00Ab"] as const)
      expect(wholeBytes(valid)).toBe(valid);
  });
  test("checks both signed boundaries before encoding a word", () => {
    const type = { type: "int8" };
    for (const value of [true, false, undefined, null])
      expect(() => coerceAbiValue(type, value)).toThrow(
        "Invalid integer value",
      );
    for (const value of [-128n, 127n])
      expect(coerceAbiValue(type, value)).toBe(value);
    for (const value of [-129n, 128n])
      expect(() => coerceAbiValue(type, value)).toThrow("int8");
  });
  test("keeps ABI boolean and text arguments distinct", () => {
    for (const value of [false, true]) {
      expect(coerceAbiValue({ type: "bool" }, value)).toBe(value);
      expect(() => coerceAbiValue({ type: "string" }, value)).toThrow(
        "must be a string",
      );
    }
    for (const value of [0, 1, "true", "false"])
      expect(() => coerceAbiValue({ type: "bool" }, value)).toThrow("boolean");
  });
  test("cuts decimals inside arrays and tuples", () => {
    const type = parseAbiParameters("(uint8,int16[])[]")[0];
    expect(coerceAbiValue(type, [[Num(255), [Num(-32768)]]])).toEqual([
      [255n, [-32768n]],
    ]);
    expect(() => coerceAbiValue(type, [[Num(256), []]])).toThrow("uint8");
    expect(coerceAbiValue({ type: "int256" }, Num("-1000000.9"))).toBe(
      -1000000n,
    );
    expect(coerceAbiValue(type, [[Num(1), [Num("2.5")]]])).toEqual([
      [1n, [2n]],
    ]);
    expect(() => coerceAbiValue(type, [[Num(1), ["2.5"]]])).toThrow("2.5");
  });
  test("retains positive signed provenance through nested ABI values", () => {
    const type = parseAbiParameters("(int16[],uint16)");
    const value = abiResult(type, [[1, -2], 3]) as [Num[], Num];
    expect(value[0].map(isSignedInteger)).toEqual([true, true]);
    expect(value[1]).toEqual(Num(3));
    expect(hostValue(value)).toEqual([[Num(1).withSigned(true), Num(-2)], 3]);
  });
});

test("nested ABI fields retain their identity through comparison and compilation", () => {
  const hex = "0x0000000000000000000000000000000000000001";
  const type = parseAbiParameters("(string name,bytes20 id,address owner)[]");
  const [entry] = abiResult(type, [
    { name: hex, id: hex, owner: hex },
  ]) as import("../../src/utils/value").Data[][];
  const values = entry;
  expect(values.map(categoryOf)).toEqual(["String", "Bytes", "Address"]);
  expect(values.map((v) => kindOf(constOperand(v)))).toEqual([
    "String",
    "Bytes",
    "Address",
  ]);
  expect(new Set(values.map(valueKey)).size).toBe(3);
  expect(values.map(String)).toEqual([hex, hex, hex]);
  expect(coerceAbiValue(type[0], [entry])).toEqual([[hex, hex, hex]]);
});

test("a fixed read checks arity and calls its target with the exact ABI bytes", async () => {
  const account = "0x0000000000000000000000000000000000000001";
  const ctx = {
    core: "0x1111111111111111111111111111111111111111",
  } as unknown as CompileCtx;
  const abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
  await expect(callReadOperand(ctx, account, abi[0], [])).rejects.toThrow(
    "balanceOf expects 1 argument(s), got 0",
  );
  const result = await callReadOperand(ctx, account, abi[0], [
    { value: account },
  ]);
  const data = encodeFunctionData({
    abi,
    functionName: "balanceOf",
    args: [account],
  });
  expect(firstWordOf(result.param)).toEqual(staticCallParam(account, data));
});

test("a constant produced as bytes cannot become a read target or an address argument", async () => {
  const account = "0x0000000000000000000000000000000000000001";
  const input = operandNode(bytes(account));
  const ctx = {} as CompileCtx;
  await expect(readTarget(ctx, "balance!", input)).rejects.toThrow("address");
  const [fn] = parseAbi(["function balanceOf(address) view returns (uint256)"]);
  await expect(callReadOperand(ctx, account, fn, [input])).rejects.toThrow(
    "address",
  );
});

test("named ABI tuples retain their names through typed conversion and encode by field", () => {
  const decode = (signature: string, raw: unknown) =>
    abiResult(parseAbiParameters(signature), raw);
  const a = decode("(uint8 count,uint256[] ids)", { count: 3, ids: [4n] });
  const b = decode("(uint256[] ids,uint8 count)", { ids: [4n], count: 3 });
  if (!Array.isArray(a)) throw new Error("expected a tuple");
  expect(tupleNames(a)).toEqual(["count", "ids"]);
  expect(a).toEqual([Num(3), [Num(4)]]);
  expect(hostValue(a)).toEqual({ count: 3, ids: [4n] });
  expect(valueEq(a, b)).toBe(true);
  expect(valueKey(a)).toEqual(valueKey(b));
  expect(() => valueEq(a, [Num(3), [Num(4)]])).toThrow();
  expect(valueEq([a], [[Num(3), [Num(4)]]])).toBe(false);
  expect(valueKey(a)).not.toEqual(valueKey([Num(3), [Num(4)]]));
  const destination = parseAbiParameters("(uint256[] ids,uint8 count)")[0];
  expect(coerceAbiValue(destination, a)).toEqual([[4n], 3n]);
  expect(() =>
    coerceAbiValue(destination, { ids: [4n], count: 3, other: true }),
  ).toThrow();
  expect(() =>
    coerceAbiValue(destination, { ids: [4n], other: true }),
  ).toThrow();
  expect(() => decode("(uint8,uint8)", [1])).toThrow();
  expect(() => decode("uint8[2]", [1])).toThrow();
});

test("a call with no outputs succeeds without returning an expression", () => {
  expect(abiResult([], undefined)).toBeUndefined();
});

test("definition parameters validate named tuples and keep their fields", () => {
  const type = parseAbiParameters("(uint8 a,uint8 b)")[0];
  expect(() => conformToAbi("arg", type, { a: 1, c: 2 })).toThrow(
    "Missing tuple field b",
  );
  const source = abiResult(parseAbiParameters("(uint8 b,uint8 a)"), {
    b: 2,
    a: 1,
  });
  const result = conformToAbi("arg", type, source);
  if (!Array.isArray(result)) throw new Error("expected a tuple");
  expect(tupleNames(result)).toEqual(["a", "b"]);
  expect(hostValue(result)).toEqual({ a: 1, b: 2 });
});

test("an ABI array cannot discard a named tuple's fields", () => {
  const tuple = abiResult(parseAbiParameters("(uint8 a,uint8 b)"), {
    a: 1,
    b: 2,
  });
  for (const type of parseAbiParameters("uint8[],uint8[2]")) {
    expect(() => coerceAbiValue(type, tuple)).toThrow("array");
    expect(() => conformToAbi("arg", type, tuple)).toThrow("list");
  }
});

test("every ABI boundary reports the failed dimension in a nested fixed array", () => {
  const inputs = parseAbiParameters("(uint8 a,bool b)[2][]");
  const short = [[{ a: 1, b: true }]];
  for (const convert of [
    () => abiResult(inputs, short),
    () => conformToAbi("arg", inputs[0], short),
    () => coerceAbiValue(inputs[0], short),
    () =>
      smartValueParam({} as CompileCtx, inputs[0], [
        [{ a: liveRead(rawParam("0x"), "uint8"), b: true }],
      ]),
  ])
    expect(convert).toThrow("Expected 2 array elements, got 1");
});
