import type { Abi, AbiFunction, AbiParameter } from "viem";
import {
  encodeAbiParameters,
  encodeFunctionData,
  parseAbiItem,
  toFunctionSelector,
  toFunctionSignature,
} from "viem";
import { ErrorInvalid } from "../errors";
import {
  hasRuntimeValue,
  type Live,
  type PlannedCall,
} from "../onchain/smart-types";
import type { Address, TransactionAction } from "../types";
import { arrayValues, tupleValues } from "./abiShape";
import { isHexString, isNum } from "./args";
import { Num } from "./Num";
import { coerceArgType, validateArgType } from "./schema";
import { isTagged } from "./value";

/** Integer arguments and their smart-batch previews must use the same word.
 * Plain calculations truncate as before. An explicit unit encodes exactly. */
export function abiInteger(number: Num): bigint {
  return number.unit === 1n ? number.toBigInt() : number.toScaledBigInt();
}

/** Viem pads an odd nibble differently in ABI encoding and hexToBytes.
 * Never choose the padding direction for the caller. */
export function wholeBytes(hex: string): `0x${string}` {
  if (hex.length % 2 || !isHexString(hex))
    throw new ErrorInvalid(`expected whole bytes, got ${hex}`);
  return hex as `0x${string}`;
}

/** Convert recursively to what the ABI encoder takes. */
export function coerceAbiValue(type: AbiParameter, value: unknown): unknown {
  const array = arrayValues(type, value);
  if (array)
    return array.items.map((item) => coerceAbiValue(array.element, item));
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
  // Packed encoding would otherwise turn any numeric input into a bool byte.
  if (type.type === "bool" && typeof value !== "boolean")
    throw new ErrorInvalid(`Invalid boolean value: "${value}"`);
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
    return wholeBytes(String(bytes));
  }
  if (
    type.type === "string" &&
    (value === true || value === false || Array.isArray(value))
  )
    throw new ErrorInvalid(`must be a string, got ${value}`);
  return value;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Check the whole argument list before mapping ABI slots, including live inputs. */
export function checkAbiArity(
  inputs: readonly AbiParameter[],
  params: readonly unknown[],
  contextLabel: string,
): void {
  if (inputs.length !== params.length)
    throw new ErrorInvalid(
      `${contextLabel} expects ${count(inputs.length, "argument")}, got ${params.length}`,
    );
}

/**
 * Validate and coerce read and write arguments. Collect parameter errors
 * into one `ErrorInvalid` so users see all of them at once.
 */
export function coerceAbiArgs(
  inputs: readonly AbiParameter[],
  params: readonly unknown[],
  contextLabel: string,
): unknown[] {
  checkAbiArity(inputs, params, contextLabel);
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
  /^function\s/.test(signature) ? signature : `function ${signature}`;

/**
 * ABI-encode a `signature + params` call into calldata, like std exec does.
 */
export const encodeSignatureCall = (
  signature: string,
  params: unknown[],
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

/** A name and arity may select a unique function. Two different selectors
 * can accept the same values, so never break a tie by ABI order. */
export function actionFunction(
  abi: Abi,
  signature: string,
  arity: number,
): AbiFunction {
  const functions = abi.filter(
    (item): item is AbiFunction => item.type === "function",
  );
  let matches: AbiFunction[];
  if (signature.includes("(")) {
    const fn = parseAbiItem(normalizeSignature(signature)) as AbiFunction;
    const wanted = toFunctionSignature(fn);
    matches = functions.filter(
      (item) => item.name === fn.name && toFunctionSignature(item) === wanted,
    );
  } else if (/^0x[0-9a-f]{8}$/i.test(signature)) {
    matches = functions.filter(
      (item) => toFunctionSelector(item) === signature.toLowerCase(),
    );
  } else {
    matches = functions.filter((item) => item.name === signature);
    if (matches.length > 1)
      matches = matches.filter((item) => item.inputs.length === arity);
  }
  if (!matches.length)
    throw new ErrorInvalid(
      `ABI has no function matching ${signature} with ${count(arity, "argument")}`,
    );
  if (matches.length > 1)
    throw new ErrorInvalid(
      `function ${signature} is overloaded, ${matches.length} signatures match ${count(arity, "argument")}`,
    );
  return matches[0];
}

export const encodeAction = (
  target: Address | Live,
  signature: string,
  params: unknown[],
  opts?: {
    value?: bigint | Live;
    from?: Address;
    abi?: Abi;
  },
): TransactionAction => {
  let fnABI: AbiFunction;

  try {
    if (opts?.abi) {
      fnABI = actionFunction(opts.abi, signature, params.length);
    } else {
      fnABI = parseAbiItem(normalizeSignature(signature)) as AbiFunction;
    }
  } catch (_err) {
    if (_err instanceof ErrorInvalid) throw _err;
    throw new ErrorInvalid(`Wrong signature format: ${signature}.`);
  }

  if (typeof target === "string") validateArgType("target", target, "address");
  if (opts?.from !== undefined) validateArgType("from", opts.from, "address");
  if (typeof opts?.value === "bigint") nativeValue(opts.value);
  const call: PlannedCall = {
    target,
    abi: fnABI,
    args: params,
    value: opts?.value,
  };
  if (hasRuntimeValue(call)) return { plannedCall: call, from: opts?.from };
  const action: TransactionAction = {
    to: target as Address,
    data: encodeCalldata(fnABI, params),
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
  params: unknown[],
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

/** The constructor inputs shared by ordinary and live init code. */
export function constructorInputs(
  signature: string,
  count: number,
): readonly AbiParameter[] {
  const trimmed = signature.trim();
  const fullSignature = trimmed.startsWith("constructor")
    ? trimmed
    : `constructor${trimmed.startsWith("(") ? trimmed : `(${trimmed})`}`;

  let inputs: readonly AbiParameter[];
  try {
    const parsed = parseAbiItem(fullSignature);
    if (parsed.type !== "constructor") throw new Error();
    inputs = parsed.inputs;
  } catch (_err) {
    throw new ErrorInvalid(`Wrong constructor signature format: ${signature}.`);
  }

  if (inputs.length !== count) {
    throw new ErrorInvalid(
      `constructor expects ${inputs.length} argument(s), got ${count}`,
    );
  }

  return inputs;
}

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
  params: unknown[],
): `0x${string}` => {
  const inputs = constructorInputs(signature, params.length);
  return encodeParams(inputs, params, "constructor params");
};

/**
 * ABI-encode standalone parameters (no function selector), like Solidity's
 * `abi.encode`. Shares the same per-param coercion as calldata encoding
 * (Num → bigint, non-hex strings → bytes).
 */
export const encodeParams = (
  inputs: readonly AbiParameter[],
  params: unknown[],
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
