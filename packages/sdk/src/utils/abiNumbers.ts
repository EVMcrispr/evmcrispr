import type { AbiParameter } from "viem";
import { tupleValues } from "./encoders";
import { Num } from "./Num";
import {
  address,
  bytes,
  type Data,
  isPositionalArray,
  named,
  nativeNumber,
  text,
} from "./value";

/** Viem returns small integers as numbers and larger ones as bigints. */
export function abiNumber(
  type: string,
  word: bigint | number,
  decimals = 0,
): Num {
  return Num.fromScaled(
    BigInt(word),
    10n ** BigInt(decimals),
    type.startsWith("int"),
  );
}

/** Resolve each leaf by its ABI declaration before any selection. */
export function abiValue(type: AbiParameter, value: unknown): Data {
  const array = type.type.match(/\[(\d*)\]$/);
  if (array) {
    if (
      !isPositionalArray(value) ||
      (array[1] && value.length !== Number(array[1]))
    )
      throw new Error(`Invalid shape for ${type.type}`);
    const element = {
      ...type,
      type: type.type.slice(0, -array[0].length),
    } as AbiParameter;
    return value.map((item) => abiValue(element, item));
  }
  if (type.type === "tuple" && "components" in type) {
    const fields = type.components;
    const items = abiValues(fields, tupleValues(fields, value));
    return fields.length && fields.every((f) => f.name)
      ? named(
          items,
          fields.map((f) => f.name!),
        )
      : items;
  }
  if (typeof value === "string") {
    if (type.type === "string") return text(value);
    if (type.type === "address") return address(value);
    if (type.type.startsWith("bytes")) return bytes(value);
  }
  if (type.type === "bool" && typeof value === "boolean") return value;
  if (typeof value === "number" || typeof value === "bigint") {
    if (/^int\d*$/.test(type.type)) return abiNumber(type.type, value);
    if (/^uint\d*$/.test(type.type)) return nativeNumber(value);
  }
  throw new Error(`Invalid decoded value for ${type.type}`);
}

/** A decoded parameter list always has an outer array, even for one output. */
export function abiValues(
  params: readonly AbiParameter[],
  values: readonly unknown[],
): Data[] {
  if (params.length !== values.length)
    throw new Error(
      `Expected ${params.length} ABI values, got ${values.length}`,
    );
  return params.map((param, i) => abiValue(param, values[i]));
}

/** A contract read unwraps its single output, which may itself be an array. */
export function abiResult(
  outputs: readonly AbiParameter[],
  value: unknown,
): Data | undefined {
  if (!outputs.length) return undefined;
  if (outputs.length === 1) return abiValue(outputs[0], value);
  if (!Array.isArray(value)) throw new Error("Expected an ABI result list");
  return abiValues(outputs, value);
}
