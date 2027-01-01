import { encodeAbiParameters, type Hex, parseAbiParameters } from "viem";

// Exercise both sides of word boundaries, including signed extension and
// the offset past a tuple that holds a fixed array.
export function* boundaries() {
  const lengths = [0, 1, 31, 32, 33, 63, 64, 65];
  for (const [i, bits] of [8, 16, 24, 32, 64, 128, 248, 256].entries()) {
    const half = 1n << BigInt(bits - 1);
    const types = `(int${bits},uint${bits}[2]),bytes`;
    const blob = `0x${"a5".repeat(lengths[i])}` as Hex;
    for (const signed of [-half, half - 1n]) {
      const high = 2n * half - 1n;
      const tuple = [signed, [0n, high]];
      const expected = encodeAbiParameters(parseAbiParameters(types), [
        tuple,
        blob,
      ]);
      yield { bits, types, blob, signed, high, expected };
    }
  }
}

// Regenerate evml-reference/checks/tests/abi-boundaries.tsv with
// bun modules/std/test/abi-boundaries.ts
export const vectors = () =>
  `${Array.from(boundaries(), ({ types, signed, high, blob, expected }) =>
    [types, signed, high, blob, expected].join("\t"),
  ).join("\n")}\n`;
if (import.meta.main) process.stdout.write(vectors());
