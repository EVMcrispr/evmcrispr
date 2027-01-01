/**
 * Decoding what `Assertions.resolve` raw-returns for a compiled operand,
 * and the one `eth_call` that produces it. This is how a value is
 * PREVIEWED (an editor showing "the current value" of a subject) and how
 * the parity harness compares the two faces: the same bytes, the same
 * decoder, the same answer.
 */
import type { AbiParameter, Address, Hex, PublicClient } from "viem";
import { decodeAbiParameters, encodeAbiParameters } from "viem";
import { abiNumber, abiValue } from "../utils/abiNumbers";
import type { Data } from "../utils/value";
import { CORE_ADDRESS } from "./addresses";
import { encodeResolve } from "./core";
import { isRuntimeValue } from "./smart-types";
import type { Scalar } from "./types";

/** Viem can decode dirty padding and out-of-range narrow integers.
 * Check the canonical prefix, allowing extra words after a complete reply. */
function checkedReturn(type: AbiParameter, data: Hex) {
  const values = decodeAbiParameters([type], data);
  const encoded = encodeAbiParameters([type], values);
  if (!data.toLowerCase().startsWith(encoded.toLowerCase()))
    throw new Error(`Invalid ABI encoding for ${type.type}`);
  return values[0];
}

/** Decode the declared result, retaining widths and nested ABI components. */
export function decodeResolved(data: Hex, type: AbiParameter, scale = 0): Data {
  if (data.length < 66)
    throw new Error(
      `resolve returned ${(data.length - 2) / 2} bytes, expected at least a word`,
    );
  const value = checkedReturn(type, data);
  if (/^u?int\d*$/.test(type.type))
    return abiNumber(type.type, value as bigint | number, scale);
  return abiValue(type, value);
}

/** Collections returns bare words inside a bytes envelope. Each record
 * occupies one word per lane, with no array length or element offsets. */
export function decodeWords(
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
    decodeResolved(`0x${payload.slice(i, i + 64)}`, { type }, scale);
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

/**
 * The `eth_call` that resolves a live operand: `Assertions.resolve` on
 * the core with the operand's OUTER constraints dropped (`resolve`
 * validates constraints before returning, so a judged param would revert
 * instead of yielding its value; nested constraints are part of what the
 * expression means and stay). A constant folded at composition time
 * never reaches the chain, so it has no call.
 */
export function resolveCall(
  operand: Scalar,
): { to: Address; data: Hex } | undefined {
  if (!isRuntimeValue(operand)) return undefined;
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
}

/**
 * Evaluate a compiled operand on-chain and decode the value: one
 * `eth_call` to {@link resolveCall}, then {@link decodeResolved}. A
 * constant is returned as is.
 */
export async function resolveOperand(
  client: PublicClient,
  operand: Scalar,
  opts: ResolveOperandOpts = {},
): Promise<Data> {
  if (!isRuntimeValue(operand)) return operand;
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
  return decodeResolved(data, abiType, scale);
}
