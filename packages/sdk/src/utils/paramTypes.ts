import type { AbiParameter } from "viem";
import { encodeAbiParameters } from "viem";
import { ErrorException } from "../errors";
import { isRuntimeValue, type RuntimeValue } from "../onchain/smart-types";
import { coerceAbiValue, tupleValues } from "./encoders";
import { Num } from "./Num";
import { coerceArgType } from "./schema";

const typeName = (type: AbiParameter): string =>
  type.type.startsWith("tuple")
    ? `(${(type as { components: readonly AbiParameter[] }).components.map(typeName).join(",")})${type.type.slice(5)}`
    : type.type;

type Live = (type: AbiParameter, value: RuntimeValue) => unknown;

/**
 * `value` as a parameter or a result of the EVM type `type`: what a call to a
 * contract with that type accepts, with the decimals of a calculation cut.
 * `name` is what errors call it. A live value inside it goes to `live`.
 */
export function conformToAbi(
  name: string,
  type: AbiParameter,
  value: unknown,
  live: Live = (_, v) => v,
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

function conform(type: AbiParameter, value: unknown, live: Live): unknown {
  if (isRuntimeValue(value)) return live(type, value);
  const array = type.type.match(/\[(\d*)\]$/);
  if (array) {
    if (!Array.isArray(value)) throw new ErrorException("expected a list");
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
    if (Array.isArray(value) || typeof value !== "object" || !value)
      return tupleValues(fields, value).map((one, i) =>
        conform(fields[i], one, live),
      );
    // The fields of a struct that was read, under the names its ABI has. The
    // declared type may not name them, and then they go in order.
    const read = value as Record<string, unknown>;
    const keys = Object.keys(read);
    if (keys.length !== fields.length) tupleValues(fields, keys);
    return Object.fromEntries(
      keys.map((key, i) => {
        const field = fields.find((f) => f.name === key) ?? fields[i];
        return [key, conform(field, read[key], live)];
      }),
    );
  }
  const coerced = coerceAbiValue(type, value);
  encodeAbiParameters([type], [coerced]);
  if (typeof coerced !== "bigint") return coerceArgType(value, type.type);
  return typeof value === "bigint" ||
    (value instanceof Num && value.isInteger())
    ? value
    : Num(coerced);
}
