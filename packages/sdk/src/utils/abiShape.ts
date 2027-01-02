import type { AbiParameter } from "viem";
import { ErrorInvalid } from "../errors";
import { isPositionalArray, named, tupleNames } from "./value";

export function formatParamType(p: AbiParameter): string {
  if (p.type.startsWith("tuple")) {
    const components =
      (p as { components?: readonly AbiParameter[] }).components ?? [];
    return `(${components.map(formatParamType).join(",")})${p.type.slice(5)}`;
  }
  return p.type;
}

export function arrayDimension(array: AbiParameter) {
  const suffix = array.type.match(/\[(\d*)\]$/);
  if (!suffix) return;
  return {
    length: suffix[1],
    element: {
      ...array,
      type: array.type.slice(0, -suffix[0].length),
    } as AbiParameter,
  };
}

/** Peel one array dimension. A named ABI tuple is never a positional list. */
export function arrayValues(type: AbiParameter, value: unknown) {
  const row = arrayDimension(type);
  if (!row) return;
  if (!isPositionalArray(value))
    throw new ErrorInvalid("Expected a positional list for an ABI array");
  if (row.length && value.length !== Number(row.length))
    throw new ErrorInvalid(
      `Expected ${row.length} array elements, got ${value.length}`,
    );
  return { ...row, items: value };
}

/** The value of each field of a tuple, given as a list or by name. Fields
 *  that are missing or left over are an error, never dropped. */
export function tupleValues(
  fields: readonly AbiParameter[],
  value: unknown,
): unknown[] {
  if (
    !value ||
    typeof value !== "object" ||
    (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)
  )
    throw new ErrorInvalid("Expected a tuple");
  const items = Array.isArray(value) ? value : Object.values(value);
  if (items.length !== fields.length)
    throw new ErrorInvalid(
      `Expected a tuple of ${fields.length} value${fields.length === 1 ? "" : "s"}, got ${items.length}`,
    );
  const keys = Array.isArray(value) ? tupleNames(value) : Object.keys(value);
  if (!keys) return items;
  if (!fields.some((f) => f.name))
    return Array.isArray(value) ? items : named(items, keys);
  const byName = new Map(keys.map((name, i) => [name, i]));
  const names = fields.map((field, i) => field.name || String(i));
  const ordered = names.map((name) => {
    const at = byName.get(name);
    if (at === undefined) throw new ErrorInvalid(`Missing tuple field ${name}`);
    byName.delete(name);
    return items[at];
  });
  return named(ordered, names);
}
