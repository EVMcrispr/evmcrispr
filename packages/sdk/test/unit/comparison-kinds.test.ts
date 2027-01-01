import { describe, expect, it } from "bun:test";
import {
  type CmpOpName,
  checkCmp,
  checkLogic,
  type OperatorKind,
} from "../../src/onchain/composition";

const ORDER: CmpOpName[] = ["Gt", "Lt", "Ge", "Le"];
const refused = (op: CmpOpName, l: OperatorKind, r: OperatorKind) => {
  const check = checkCmp(op, l, r) as { ok: boolean; reason?: string };
  return check.ok ? undefined : check.reason;
};

describe("what an on-chain comparison may compare", () => {
  it("compares a kind with itself, for equality and for nothing else", () => {
    for (const kind of [
      "Bool",
      "String",
      "Bytes",
      "Address",
      "Bytes32",
    ] as const) {
      expect(refused("Eq", kind, kind), kind).toBeUndefined();
      expect(refused("Ne", kind, kind), kind).toBeUndefined();
      for (const op of ORDER)
        expect(refused(op, kind, kind), kind).toBeString();
    }
  });

  it("orders numbers, whatever their sign", () => {
    for (const op of ["Eq", "Ne", ...ORDER] as const)
      expect(refused(op, "Int", "Uint"), op).toBeUndefined();
  });

  it("takes a boolean or a text against another kind on neither side", () => {
    for (const [a, b] of [
      ["Bool", "Uint"],
      ["Bool", "String"],
      ["String", "Uint"],
      ["String", "Bytes"],
      ["Bytes", "Uint"],
    ] as const)
      for (const [l, r] of [
        [a, b],
        [b, a],
      ])
        expect(refused("Eq", l, r), `${l} == ${r}`).toContain("cannot compare");
    expect(refused("Eq", "Bytes", "Bytes32")).toBeUndefined();
  });
});

it("uses bitwise xor only for two numeric operands", () => {
  expect(checkLogic("xor", "Int", "Uint")).toEqual({
    ok: true,
    result: "Uint",
  });
  expect(checkLogic("xor", "Bool", "Bool")).toEqual({
    ok: true,
    result: "Bool",
  });
  for (const op of ["and", "or", "xor"] as const) {
    expect(checkLogic(op, "Bool", "Uint").ok).toBe(false);
    expect(checkLogic(op, "Int", "Bool").ok).toBe(false);
  }
});
