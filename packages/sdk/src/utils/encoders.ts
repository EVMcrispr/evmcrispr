import type { Abi, AbiFunction, AbiParameter } from "viem";
import {
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
  parseAbiItem,
} from "viem";

import { ErrorInvalid } from "../errors";
import {
  hasRuntimeValue,
  type Live,
  type PlannedCall,
} from "../onchain/smart-types";
import type { Address, TransactionAction } from "../types";
import { isHexString, isNum } from "./args";
import { Num } from "./Num";
import { coerceArgType, validateArgType } from "./schema";
import { StringValue } from "./stringValue";
import {
  isPositionalArray,
  isTagged,
  named,
  tupleNames,
  type Value,
} from "./value";

export type Param =
  | string
  | StringValue
  | boolean
  | number
  | bigint
  | Num
  | Live
  | Param[]
  | { [key: string]: Param };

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
      `Expected a tuple of ${count(fields.length, "value")}, got ${items.length}`,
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

/** Integer arguments and their smart-batch previews must use the same word.
 * Plain calculations truncate as before. An explicit unit encodes exactly. */
export function abiInteger(number: Num): bigint {
  return number.unit === 1n ? number.toBigInt() : number.toScaledBigInt();
}

/** Convert recursively to what the ABI encoder takes. */
export function coerceAbiValue(type: AbiParameter, value: unknown): unknown {
  const array = type.type.match(/\[(\d*)\]$/);
  if (array) {
    if (!isPositionalArray(value)) throw new ErrorInvalid("Expected an array");
    if (array[1] && value.length !== Number(array[1]))
      throw new ErrorInvalid(`Expected ${array[1]} array elements`);
    const element = {
      ...type,
      type: type.type.slice(0, -array[0].length),
    } as AbiParameter;
    return value.map((entry) => coerceAbiValue(element, entry));
  }
  if (type.type === "tuple") {
    const fields = (type as { components: readonly AbiParameter[] }).components;
    const values = tupleValues(fields, value);
    return fields.map((field, i) => coerceAbiValue(field, values[i]));
  }
  if (isTagged(value)) {
    if (type.type === "address" && value.kind !== "Address")
      throw new ErrorInvalid(`must be an address, got ${value}`);
    if (type.type.startsWith("bytes") && value.kind === "Text")
      throw new ErrorInvalid(`must be bytes, got ${value}`);
    value = value.value;
  }
  const integer = /^(u?int)(\d*)$/.exec(type.type);
  if (integer) {
    if (typeof value === "boolean" || value === undefined || value === null)
      throw new ErrorInvalid("Invalid integer value");
    if (!isNum(value) || (typeof value === "string" && value.includes(".")))
      throw new ErrorInvalid(`must be a number, got ${value}`);
    const result = abiInteger(Num(value));
    const bits = BigInt(integer[2] || "256");
    const signed = integer[1] === "int";
    const min = signed ? -(1n << (bits - 1n)) : 0n;
    const max = signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
    if (result < min || result > max)
      throw new ErrorInvalid(`Integer does not fit ${type.type}`);
    return result;
  }
  if (/^bytes\d*$/.test(type.type)) {
    // A whole number is 32 bytes for a bytes32, in a list or tuple too.
    const bytes =
      type.type === "bytes32" ? coerceArgType(value, "bytes32") : value;
    if (!isHexString(bytes))
      throw new ErrorInvalid(`must be bytes, got ${value}`);
    // Viem can turn an odd nibble into different bytes in its ABI encoder
    // and hexToBytes. Never choose the padding direction for the caller.
    const hex = String(bytes);
    if (hex.length % 2)
      throw new ErrorInvalid(`expected whole bytes, got ${hex}`);
    return hex;
  }
  if (type.type === "address" && value instanceof StringValue)
    throw new ErrorInvalid(`must be an address, got ${value}`);
  if (type.type === "string" && value instanceof StringValue)
    return value.value;
  if (
    type.type === "string" &&
    (value === true || value === false || Array.isArray(value))
  )
    throw new ErrorInvalid(`must be a string, got ${value}`);
  return value;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * Validate and coerce read and write arguments. Collect parameter errors
 * into one `ErrorInvalid` so users see all of them at once.
 */
export function coerceAbiArgs(
  inputs: readonly AbiParameter[],
  params: readonly unknown[],
  contextLabel: string,
): unknown[] {
  if (inputs.length !== params.length)
    throw new ErrorInvalid(
      `${contextLabel} expects ${count(inputs.length, "argument")}, got ${params.length}`,
    );
  const errors: string[] = [];
  const encodedParams: unknown[] = [];

  inputs.forEach((paramType, i) => {
    const { name, type } = paramType;
    try {
      const resolved = coerceAbiValue(paramType, params[i]);
      encodeAbiParameters([paramType], [resolved]);
      encodedParams.push(resolved);
    } catch (err) {
      const err_ = err as Error;
      errors.push(
        `-param ${name ?? i} of type ${type}: ${
          err_.message.split(" (")[0] ?? err_.message
        }. Got ${params[i] ?? "none"}`,
      );
    }
  });

  if (errors.length) {
    throw new ErrorInvalid(
      `error when encoding ${contextLabel}:\n${errors.join("\n")}`,
    );
  }

  return encodedParams;
}

/** Normalize a human-readable function signature to a parseable ABI form
 *  ("transfer(address,uint256)" → "function transfer(address,uint256)"). */
export const normalizeSignature = (signature: string): string =>
  signature.startsWith("function") ? signature : `function ${signature}`;

/**
 * ABI-encode a `signature + params` call into calldata, like std exec does.
 */
export const encodeSignatureCall = (
  signature: string,
  params: (Param | Value)[],
): `0x${string}` => {
  let fnABI: AbiFunction;
  try {
    fnABI = parseAbiItem(normalizeSignature(signature)) as AbiFunction;
  } catch (_err) {
    throw new ErrorInvalid(`Wrong signature format: ${signature}.`);
  }
  return encodeCalldata(fnABI, params);
};

/** The native currency a call sends, in wei. */
export function nativeValue(value: unknown): bigint {
  const wei = Num(value as Num).truncBigInt();
  if (wei < 0n || wei >> 256n)
    throw new ErrorInvalid(`the value to send does not fit uint256: ${wei}`);
  return wei;
}

export const encodeAction = (
  target: Address | Live,
  signature: string,
  params: (Param | Value)[],
  opts?: {
    value?: bigint | Live;
    from?: Address;
    abi?: Abi;
  },
): TransactionAction => {
  let fnABI: AbiFunction;

  try {
    if (opts?.abi) {
      fnABI = getAbiItem({ abi: opts.abi, name: signature }) as AbiFunction;
    } else {
      fnABI = parseAbiItem(normalizeSignature(signature)) as AbiFunction;
    }
  } catch (_err) {
    throw new ErrorInvalid(`Wrong signature format: ${signature}.`);
  }

  if (typeof target === "string") validateArgType("target", target, "address");
  if (opts?.from !== undefined) validateArgType("from", opts.from, "address");
  const call: PlannedCall = {
    target,
    abi: fnABI,
    args: params,
    value: opts?.value,
  };
  if (hasRuntimeValue(call)) return { plannedCall: call, from: opts?.from };
  const action: TransactionAction = {
    to: target as Address,
    data: encodeCalldata(fnABI, params as Param[]),
  };
  if (opts?.value !== undefined) action.value = opts.value as bigint;
  if (opts?.from !== undefined) action.from = opts.from;
  encodedCalls.set(action, call);
  return action;
};

// Preserve ABI information for smart return capture without changing ordinary
// action serialization or sending compiler metadata to wallet providers.
const encodedCalls = new WeakMap<TransactionAction, PlannedCall>();
export const getEncodedCall = (
  action: TransactionAction,
): PlannedCall | undefined => action.plannedCall ?? encodedCalls.get(action);

export const encodeCalldata = (
  abiFn: AbiFunction,
  params: (Param | Value)[],
): `0x${string}` => {
  const methodName = abiFn.name;
  const encodedParams = coerceAbiArgs(
    abiFn.inputs,
    params,
    `${methodName} call`,
  );

  /**
   * Need to encode the function call as a whole to take into account previous parameter
   * encodings when generating the offset values of possible dynamic type parameters.
   * See https://docs.soliditylang.org/en/v0.8.16/abi-spec.html#use-of-dynamic-types
   * for more information on how dynamic types are encoded
   */
  return encodeFunctionData({
    abi: [abiFn],
    functionName: methodName,
    args: encodedParams,
  });
};

/**
 * ABI-encode constructor parameters (no function selector). Returns the
 * encoded bytes that should be appended to a contract's creation bytecode
 * to produce its full init code.
 *
 * @example
 * const encoded = encodeConstructorParams(
 *   "constructor(string,uint8)",
 *   ["MyToken", 18],
 * );
 * const initCode = concatHex([creationBytecode, encoded]);
 */
export const encodeConstructorParams = (
  signature: string,
  params: (Param | Value)[],
): `0x${string}` => {
  const trimmed = signature.trim();
  const fullSignature = trimmed.startsWith("constructor")
    ? trimmed
    : `constructor${trimmed.startsWith("(") ? trimmed : `(${trimmed})`}`;

  let inputs: readonly AbiParameter[];
  try {
    const parsed = parseAbiItem(fullSignature) as {
      inputs: readonly AbiParameter[];
    };
    inputs = parsed.inputs;
  } catch (_err) {
    throw new ErrorInvalid(`Wrong constructor signature format: ${signature}.`);
  }

  if (inputs.length !== params.length) {
    throw new ErrorInvalid(
      `constructor expects ${inputs.length} argument(s), got ${params.length}`,
    );
  }

  return encodeParams(inputs, params, "constructor params");
};

/**
 * ABI-encode standalone parameters (no function selector), like Solidity's
 * `abi.encode`. Shares the same per-param coercion as calldata encoding
 * (Num → bigint, non-hex strings → bytes).
 */
export const encodeParams = (
  inputs: readonly AbiParameter[],
  params: (Param | Value)[],
  contextLabel = "params",
): `0x${string}` => {
  if (inputs.length !== params.length) {
    throw new ErrorInvalid(
      `expected ${inputs.length} value(s), got ${params.length}`,
    );
  }
  const encodedParams = coerceAbiArgs(inputs, params, contextLabel);
  return encodeAbiParameters(inputs as AbiParameter[], encodedParams);
};
