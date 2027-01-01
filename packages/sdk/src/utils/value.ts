import {
  getAddress,
  type Hex,
  isAddress,
  isHex,
  type Address as ViemAddress,
} from "viem";
import { isRuntimeValue, type Live } from "../onchain/smart-types";
import type { Param } from "./encoders";
import { Num } from "./Num";
import { StringValue, stringValue } from "./stringValue";

// A named ABI tuple may itself have fields called "kind" and "value".
// Recognize our scalars by their prototype when adapting old bindings.
class Tagged<K extends string, V extends string> {
  constructor(
    readonly kind: K,
    readonly value: V,
  ) {}
  toString(): string {
    return this.value;
  }
}

export function isTagged(value: unknown): value is Text | Address | Bytes {
  return value instanceof Tagged;
}

export type Bool = boolean;
export type Text = Tagged<"Text", string>;
/** Preserve source spelling for print and @str. Equality only needs the
 * 20 bytes, even when a later use as a target would fail checksum validation. */
export class Address extends Tagged<"Address", ViemAddress> {
  constructor(value: string) {
    if (typeof value !== "string" || !isAddress(value, { strict: false }))
      throw new Error("Expected an address");
    super("Address", value);
  }

  get key(): ViemAddress {
    return addressKey(this.value);
  }

  get checksum(): ViemAddress {
    const checksum = checkedChecksum(this.value);
    if (!checksum) throw new Error(`Invalid address checksum: ${this.value}`);
    return checksum;
  }

  equals(other: Address | ViemAddress): boolean {
    return isAddressValue(other) && this.key === addressKey(other);
  }
}

export function isAddressValue(value: unknown): value is Address | ViemAddress {
  return (
    value instanceof Address ||
    (typeof value === "string" && isAddress(value, { strict: false }))
  );
}

export function addressKey(value: Address | string): ViemAddress {
  return (
    typeof value === "string" ? value : value.value
  ).toLowerCase() as ViemAddress;
}

function checkedChecksum(value: string): ViemAddress | undefined {
  return isAddress(value) ? getAddress(value) : undefined;
}

/** Never silently correct a mistyped address in a review or console entry. */
export function displayAddress(value: string): string {
  return checkedChecksum(value) ?? value;
}

export type Bytes = Tagged<"Bytes", Hex>;

/** Resolved at every depth, including inside ABI tuples. */
export type Data = Num | Bool | Text | Address | Bytes | Data[];
/** An entire array can be live, or just some of its elements. */
export type Value = Data | Live<Data> | Value[];

export function text(value: string): Text {
  return new Tagged("Text", value);
}

export function bytes(value: string): Bytes {
  if (!isHex(value)) throw new Error("Expected hexadecimal bytes");
  return new Tagged("Bytes", value);
}

export function address(value: string): Address {
  return new Address(value);
}

// Named ABI tuples are arrays in ABI order. EVML records already arrive
// as arrays of pairs and never acquire this metadata.
const names = Symbol("tuple fields");
export function tupleNames(
  items: readonly unknown[],
): readonly string[] | undefined {
  return (items as readonly unknown[] & { [names]?: string[] })[names];
}

/** Named tuples share array storage, but are not ABI array inputs. */
export function isPositionalArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && !tupleNames(value);
}

export function named<T>(items: T[], fields: readonly string[]): T[] {
  return Object.defineProperty(items, names, { value: fields });
}

// A host reading a binding expects viem's primitive unsigned integers.
// Keep their representation out of numeric equality and arithmetic.
const native = new WeakMap<Num, number | bigint | "capture">();

/** A captured scalar reaches the host as Num, nested integers as bigint.
 * This only touches freshly decoded event and error fields. */
export function captureProjection(value: Data): Data {
  function mark(item: Data) {
    if (item instanceof Num) native.set(item, "capture");
    else if (Array.isArray(item)) item.forEach(mark);
  }
  if (value instanceof Num) native.delete(value);
  else if (Array.isArray(value)) value.forEach(mark);
  return value;
}

export function nativeNumber(value: number | bigint): Num {
  const num = Num(value);
  native.set(num, value);
  return num;
}

/** Untyped external strings use the same spelling rules as EVML literals. */
export function stringKind(value: string) {
  if (isAddress(value, { strict: false })) return "Address";
  if (isHex(value)) return value.length === 66 ? "Bytes32" : "Bytes";
  return "String";
}

/** Normalize at a native input boundary. Typed leaves retain their kind. */
export function toValue(value: unknown): Value {
  if (
    isRuntimeValue(value) ||
    isTagged(value) ||
    value instanceof Num ||
    typeof value === "boolean"
  )
    return value;
  if (Array.isArray(value)) {
    const fields = tupleNames(value);
    const items = value.map(toValue);
    return fields ? named(items, fields) : items;
  }
  if (typeof value === "number" || typeof value === "bigint")
    return nativeNumber(value);
  switch (
    value instanceof StringValue
      ? value.kind
      : typeof value === "string"
        ? stringKind(value)
        : null
  ) {
    case "String":
      return text(String(value));
    case "Address":
      return address(String(value));
    case "Bytes":
    case "Bytes32":
      return bytes(String(value));
  }
  if (
    value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return named(Object.values(value).map(toValue), Object.keys(value));
  }
  throw new Error("Expected an EVML value");
}

/** A known-only consumer must check every leaf, including a named tuple. */
export function dataOf(input: unknown): Data {
  const value = toValue(input);
  assertResolved(value);
  return value;
}

function assertResolved(value: Value): asserts value is Data {
  if (isRuntimeValue(value))
    throw new Error("Cannot resolve a live value at build time");
  if (Array.isArray(value)) value.forEach(assertResolved);
}

/** Transitional projection for modules that still consume Param. */
export function moduleValue(value: Value): Param {
  return project(value, false);
}

export function hostValue(value: Value): Param {
  return project(value, true);
}

function project(value: Value, host: boolean): Param {
  if (value instanceof Num) {
    const origin = native.get(value);
    if (origin === "capture")
      return host || !value.signed ? value.toBigInt() : value;
    return origin ?? value;
  }
  if (Array.isArray(value)) {
    const fields = tupleNames(value);
    const items = value.map((item) => project(item, host));
    return fields
      ? Object.fromEntries(fields.map((name, i) => [name, items[i]]))
      : items;
  }
  if (!isTagged(value)) return value;
  if (host || value.kind === "Address") return value.value;
  return stringValue(value.kind === "Text" ? "String" : "Bytes", value.value);
}

/** A service or ABI call needs a primitive for a known scalar. A live one
 * must reach the compiler untouched. */
export function unwrap<T>(
  value: T,
): T extends Text | Address | Bytes ? T["value"] : T;
export function unwrap(value: unknown): unknown {
  return isTagged(value) ? value.value : value;
}
