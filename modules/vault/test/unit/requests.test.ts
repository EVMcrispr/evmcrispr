import { describe, expect, it } from "bun:test";
import { parseRequestId } from "../../src/utils/requests";

describe("Vault > --request-id", () => {
  const parse = (id?: string) => parseRequestId({ "request-id": id });

  it("is a number from 0, which is also what it is when left out", () => {
    expect(parse()).toBe(0n);
    expect(parse("0")).toBe(0n);
    expect(parse("7")).toBe(7n);
  });

  it("is nothing else", () => {
    expect(() => parse("-1")).toThrow("must not be negative");
    expect(() => parse("first")).toThrow("must be a number, got first");
  });
});
