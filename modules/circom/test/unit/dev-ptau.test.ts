import { describe, expect, it } from "bun:test";
import { buildDevPtau } from "../../src/utils/devPtau";
import { getBn128, loadSnarkjs } from "../../src/utils/snarkjs";

/** The sections of a binary file, by id. */
function sections(file: Uint8Array): Map<number, Uint8Array> {
  const view = new DataView(file.buffer, file.byteOffset);
  const found = new Map<number, Uint8Array>();
  for (let at = 12, left = view.getUint32(8, true); left > 0; left--) {
    const size = Number(view.getBigUint64(at + 4, true));
    found.set(view.getUint32(at, true), file.slice(at + 12, at + 12 + size));
    at += 12 + size;
  }
  return found;
}

describe("Circom > powers of tau made here", () => {
  it("are what snarkjs prepares from the same secret, byte for byte", async () => {
    const snarkjs = await loadSnarkjs();
    const ours = await buildDevPtau(await getBn128(), 4);
    const prepared: { type: "mem"; data?: Uint8Array } = { type: "mem" };
    // It reads the powers (sections 2 to 7) and derives the rest itself.
    await snarkjs.powersOfTau.preparePhase2(
      { type: "mem", data: ours },
      prepared,
    );
    const [mine, theirs] = [ours, prepared.data!].map(sections);
    expect([...mine.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 12, 13, 14, 15]);
    for (const [id, data] of theirs)
      expect(Buffer.compare(mine.get(id)!, data), `section ${id}`).toBe(0);
    expect(mine.size).toBe(theirs.size);
  });

  it("are the powers of one secret", async () => {
    // With tau 2, each point of the first section is twice the one before.
    const curve = (await getBn128()) as any;
    const file = await buildDevPtau(curve, 3, () => 2n);
    const tauG1 = sections(file).get(2)!;
    const size = curve.G1.F.n8 * 2;
    const point = (i: number) => tauG1.slice(i * size, (i + 1) * size);
    expect(curve.G1.eq(point(0), curve.G1.g)).toBe(true);
    for (let i = 1; i < 15; i++)
      expect(curve.G1.eq(point(i), curve.G1.double(point(i - 1)))).toBe(true);
  });

  it("differ from one file to the next", async () => {
    const curve = await getBn128();
    const [a, b] = [await buildDevPtau(curve, 2), await buildDevPtau(curve, 2)];
    expect(Buffer.compare(a, b)).not.toBe(0);
  });
});
