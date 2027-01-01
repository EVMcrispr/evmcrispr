/**
 * Decoding what `Assertions.resolve` raw-returns for a compiled operand,
 * and the one `eth_call` that produces it. This is how a value is
 * PREVIEWED (an editor showing "the current value" of a subject) and how
 * the parity harness compares the two faces: the same bytes, the same
 * decoder, the same answer.
 */
import type { AbiParameter, Address, Hex, PublicClient } from "viem";
import { decodeAbiParameters, encodeAbiParameters, getAddress } from "viem";
import { abiNumber, abiValue } from "../utils/abiNumbers";
import { Num } from "../utils/Num";
import { address, bytes, type Data, text } from "../utils/value";
import { CORE_ADDRESS } from "./addresses";
import { encodeResolve } from "./core";
import type { Category, Operand } from "./types";

/** The inverse of `categoryFromAbiType`: the canonical ABI type a
 *  category's resolved bytes decode as. */
export function abiTypeOfCategory(cat: Category): string {
  return ABI_TYPE[cat];
}

const ABI_TYPE: Record<Category, string> = {
  Uint: "uint256",
  Int: "int256",
  Address: "address",
  Bool: "bool",
  Bytes32: "bytes32",
  String: "string",
  Bytes: "bytes",
};

/** Viem can decode dirty padding and out-of-range narrow integers.
 * Check the canonical prefix, allowing extra words after a complete reply. */
function checkedReturn(type: AbiParameter, data: Hex) {
  const values = decodeAbiParameters([type], data);
  const encoded = encodeAbiParameters([type], values);
  if (!data.toLowerCase().startsWith(encoded.toLowerCase()))
    throw new Error(`Invalid ABI encoding for ${type.type}`);
  return values[0];
}

/** Resolve a declared ABI result before falling back to category defaults. */
function decodeAbi(data: Hex, type: AbiParameter, scale: number): Data {
  const value = checkedReturn(type, data);
  if (/^u?int\d*$/.test(type.type))
    return abiNumber(type.type, value as bigint | number, scale);
  return abiValue(type, value);
}

/** Collections returns bare words inside a bytes envelope. Each record
 * occupies one word per lane, with no array length or element offsets. */
function decodeWords(
  data: Hex,
  element: string,
  scale: number,
  lanes?: readonly AbiParameter[],
): Data[] {
  const payload = checkedReturn({ type: "bytes" }, data) as Hex;
  const width = 64 * (lanes?.length ?? 1);
  if (!width || (payload.length - 2) % width)
    throw new Error("Incomplete packed word or record");
  const read = (i: number, type: string) =>
    decodeWord(`0x${payload.slice(i, i + 64)}`, type, scale);
  const items: Data[] = [];
  for (let i = 2; i < payload.length; i += width) {
    items.push(
      lanes
        ? lanes.map((lane, j) => read(i + 64 * j, lane.type))
        : read(i, element),
    );
  }
  return items;
}

/** A decodeAs array denotes packed words for older untyped producers. */
export function decodeResolved(
  data: Hex,
  cat: Category,
  scale = 0,
  decodeAs?: string,
): Data {
  if (decodeAs?.endsWith("[]"))
    return decodeWords(data, decodeAs.slice(0, -2), scale);
  const type = decodeAs ?? ABI_TYPE[cat];
  if (type === "string" || type === "bytes")
    return decodeAbi(data, { type }, scale);
  if (data.length < 66) {
    throw new Error(
      `resolve returned ${(data.length - 2) / 2} bytes, expected at least a word`,
    );
  }
  return decodeWord(data.slice(0, 66) as Hex, type, scale);
}

/** Viem removes exactly the right padding declared by bytesN, including
 * when the actual value also ends in zeroes. */
export function decodeWord(word: Hex, abiType: string, scale: number): Data {
  return decodeAbi(word, { type: abiType }, scale);
}

/**
 * The `eth_call` that resolves a live operand: `Assertions.resolve` on
 * the core with the operand's OUTER constraints dropped (`resolve`
 * validates constraints before returning, so a judged param would revert
 * instead of yielding its value; nested constraints are part of what the
 * expression means and stay). A constant folded at composition time
 * never reaches the chain, so it has no call.
 */
export function resolveCall(
  operand: Operand,
): { to: Address; data: Hex } | undefined {
  if (operand.kind === "const") return undefined;
  return {
    to: CORE_ADDRESS,
    data: encodeResolve({ ...operand.param, constraints: [] }),
  };
}

export interface ResolveOperandOpts {
  /** Where the core is installed, when not at its canonical address. */
  core?: Address;
  /** Sender to evaluate the call as. Anything reading ORIGIN or CALLER
   *  sees this; without it a call has no sender and `@tx.from!` reads
   *  the zero address. */
  from?: Address;
  gasPrice?: bigint;
  /** Fallback for operands without a declared ABI or collection layout. */
  decodeAs?: string;
}

/** A build-time constant as the value it already is. */
function resolvedConst(operand: Operand & { kind: "const" }): Data {
  const { cat, value } = operand;
  if (cat === "Bool") return value === true;
  if (cat === "Address") return address(getAddress(String(value)));
  if (cat === "String") return text(String(value));
  if (cat === "Bytes" || cat === "Bytes32") {
    return bytes(String(value));
  }
  return Num(value).withSigned(cat === "Int");
}

/**
 * Evaluate a compiled operand on-chain and decode the value: one
 * `eth_call` to {@link resolveCall}, then {@link decodeResolved}. A
 * constant is returned as is.
 */
export async function resolveOperand(
  client: PublicClient,
  operand: Operand,
  opts: ResolveOperandOpts = {},
): Promise<Data> {
  if (operand.kind === "const") return resolvedConst(operand);
  const call = resolveCall(operand) as { to: Address; data: Hex };
  const { data = "0x" } = await client.call({
    to: opts.core ?? call.to,
    data: call.data,
    ...(opts.from === undefined ? {} : { account: opts.from }),
    ...(opts.gasPrice === undefined ? {} : { gasPrice: opts.gasPrice }),
  });
  const { collection, abiType, scale = 0 } = operand;
  if (collection?.transport === "words")
    return decodeWords(data, collection.element.type, scale, collection.lanes);
  if (abiType) return decodeAbi(data, abiType, scale);
  if (collection) {
    const { element } = collection;
    return decodeAbi(
      data,
      { ...element, type: `${element.type}[]` } as AbiParameter,
      scale,
    );
  }
  return decodeResolved(data, operand.cat, scale, opts.decodeAs);
}
