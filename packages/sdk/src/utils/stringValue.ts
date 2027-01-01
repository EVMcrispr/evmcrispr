import type { Category } from "../onchain/types";

/** A primitive suffices unless classifying its spelling would lose its kind.
 * In particular, a 20-byte payload and an address can look identical. */
export class StringValue {
  constructor(
    readonly kind: "String" | "Bytes",
    readonly value: string,
  ) {}

  toString(): string {
    return this.value;
  }

  toJSON(): string {
    return this.value;
  }
}

export function stringValue(
  kind: Category,
  value: string,
): string | StringValue {
  if (kind === "String" && /^0x[0-9a-fA-F]*$/.test(value))
    return new StringValue(kind, value);
  if (kind === "Bytes" && value.length === 42)
    return new StringValue(kind, value);
  return value;
}

/** Quoted hex spells bytes only when it has a whole number of octets. */
export function quotedValue(value: string): string | StringValue {
  return value.length % 2 ? stringValue("String", value) : value;
}
