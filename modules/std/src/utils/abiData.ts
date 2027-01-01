import type { AbiParameter, Hex } from "viem";
import { bytesToBigInt, hexToBytes, sliceHex } from "viem";

const utf8 = new TextDecoder("utf-8", { fatal: true });

const itemOf = (p: AbiParameter): [AbiParameter, number | undefined] | null => {
  const array = p.type.match(/^(.*)\[(\d*)\]$/);
  if (!array) return null;
  return [{ ...p, type: array[1] }, array[2] ? Number(array[2]) : undefined];
};

const fieldsOf = (p: AbiParameter): readonly AbiParameter[] =>
  "components" in p ? p.components : [];

function isDynamic(p: AbiParameter): boolean {
  const array = itemOf(p);
  if (array) return array[1] === undefined || isDynamic(array[0]);
  if (p.type === "tuple") return fieldsOf(p).some(isDynamic);
  return p.type === "string" || p.type === "bytes";
}

/** The bytes a type takes where it is listed. */
function headSize(p: AbiParameter): number {
  if (isDynamic(p)) return 32;
  const array = itemOf(p);
  if (array) return (array[1] as number) * headSize(array[0]);
  if (p.type === "tuple")
    return fieldsOf(p).reduce((size, field) => size + headSize(field), 0);
  return 32;
}

/**
 * Throws when `data` is not of the declared types. viem reads past much of
 * it: an address with something in the 12 bytes before it, a number that
 * its type does not hold, a text that is not one. The value would then not
 * be what the data says (rule V22). Data after the last value is allowed.
 */
export function checkAbiData(params: readonly AbiParameter[], data: Hex): void {
  const all = hexToBytes(data);

  const wordAt = (at: number): bigint => {
    if (at + 32 > all.length) throw new Error("the data ends too early");
    return bytesToBigInt(all.subarray(at, at + 32));
  };
  /** A length or an offset, which the data has room for. */
  const sizeAt = (at: number): number => {
    const size = wordAt(at);
    if (size > BigInt(all.length)) throw new Error("the data ends too early");
    return Number(size);
  };
  const wrong = (p: AbiParameter, at: number): never => {
    throw new Error(`${sliceHex(data, at, at + 32)} is not of type ${p.type}`);
  };

  const checkAll = (list: Iterable<AbiParameter>, start: number): void => {
    let at = start;
    for (const p of list) {
      check(p, isDynamic(p) ? start + sizeAt(at) : at);
      at += headSize(p);
    }
  };

  const check = (p: AbiParameter, at: number): void => {
    const array = itemOf(p);
    if (array) {
      const [item, fixed] = array;
      const size = fixed ?? sizeAt(at);
      const items = Array.from({ length: size }, () => item);
      checkAll(items, fixed === undefined ? at + 32 : at);
      return;
    }
    if (p.type === "tuple") {
      checkAll(fieldsOf(p), at);
      return;
    }
    if (p.type === "string" || p.type === "bytes") {
      const end = at + 32 + sizeAt(at);
      if (end > all.length) throw new Error("the data ends too early");
      if (p.type === "bytes") return;
      try {
        utf8.decode(all.subarray(at + 32, end));
      } catch {
        throw new Error("the bytes of a string are not text");
      }
      return;
    }
    const word = wordAt(at);
    const [, kind, bits] = p.type.match(/^([a-z]+)(\d*)$/) ?? [];
    const size = Number(bits || 256);
    const fits =
      kind === "address"
        ? word >> 160n === 0n
        : kind === "bool"
          ? word <= 1n
          : kind === "uint"
            ? word >> BigInt(size) === 0n
            : kind === "int"
              ? BigInt.asUintN(256, BigInt.asIntN(size, word)) === word
              : true;
    if (!fits) wrong(p, at);
  };

  checkAll(params, 0);
}
