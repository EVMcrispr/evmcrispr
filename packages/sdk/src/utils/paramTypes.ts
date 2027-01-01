import type { AbiParameter } from "viem";
import { encodeAbiParameters } from "viem";
import { ErrorException } from "../errors";
import { isRuntimeValue, type Live } from "../onchain/smart-types";
import { coerceAbiValue, tupleValues } from "./encoders";
import { Num } from "./Num";
import { coerceArgType } from "./schema";
import { isPositionalArray, named, tupleNames } from "./value";

const typeName = (type: AbiParameter): string =>
  type.type.startsWith("tuple")
    ? `(${(type as { components: readonly AbiParameter[] }).components.map(typeName).join(",")})${type.type.slice(5)}`
    : type.type;

type ResolveLive = (type: AbiParameter, value: Live) => unknown;

/**
 * `value` as a parameter or a result of the EVM type `type`: what a call to a
 * contract with that type accepts, with the decimals of a calculation cut.
 * `name` is what errors call it. A live value inside it goes to `live`.
 */
export function conformToAbi(
  name: string,
  type: AbiParameter,
  value: unknown,
  live: ResolveLive = (_, v) => v,
): unknown {
  try {
    return conform(type, value, live);
  } catch (error) {
    const why = (error as Error).message.split(" (")[0].split("\n")[0];
    throw new ErrorException(
      `${name} is not a value for ${typeName(type)}: ${why}`,
    );
  }
}

function conform(
  type: AbiParameter,
  value: unknown,
  live: ResolveLive,
): unknown {
  if (isRuntimeValue(value)) return live(type, value);
  const array = type.type.match(/\[(\d*)\]$/);
  if (array) {
    if (!isPositionalArray(value)) throw new ErrorException("expected a list");
    if (array[1] && value.length !== Number(array[1]))
      throw new ErrorException(
        `expected ${array[1]} values, got ${value.length}`,
      );
    const item = {
      ...type,
      type: type.type.slice(0, -array[0].length),
    } as AbiParameter;
    return value.map((one) => conform(item, one, live));
  }
  if (type.type === "tuple") {
    const fields = (type as { components: readonly AbiParameter[] }).components;
    const ordered = tupleValues(fields, value);
    const items = ordered.map((one, i) => conform(fields[i], one, live));
    const names = tupleNames(ordered);
    if (!names) return items;
    return Array.isArray(value)
      ? named(items, names)
      : Object.fromEntries(names.map((name, i) => [name, items[i]]));
  }
  const coerced = coerceAbiValue(type, value);
  encodeAbiParameters([type], [coerced]);
  if (typeof coerced !== "bigint")
    return type.type === "bytes32" ? coerceArgType(value, type.type) : value;
  return typeof value === "bigint" ||
    (value instanceof Num && value.unit === 1n && value.isInteger())
    ? value
    : Num(coerced).withSigned(value instanceof Num && value.signed);
}
