/**
 * A powers-of-tau file made here, prepared for phase 2.
 *
 * snarkjs makes one in steps that never know the secret, as a ceremony must:
 * the last, `preparePhase2`, turns the points into Lagrange ones by a
 * Fourier transform over the curve, half a minute for a 2^10 file. Whoever
 * makes a development file knows its secret, so every point is computed as
 * what it is: the generator times a number. The file is the one snarkjs
 * would write, with no contribution in it.
 */

/** What is used of an ffjavascript group. Points are bytes: 2 coordinates
 *  when affine, 3 when not. */
interface Group {
  F: { n8: number };
  g: Uint8Array;
  zero: Uint8Array;
  zeroAffine: Uint8Array;
  add(a: Uint8Array, b: Uint8Array): Uint8Array;
  double(a: Uint8Array): Uint8Array;
  toAffine(a: Uint8Array): Uint8Array;
  batchToAffine(points: Uint8Array): Promise<Uint8Array>;
}
interface Curve {
  q: bigint;
  F1: { n8: number };
  Fr: { w: Uint8Array[]; toObject(a: Uint8Array): bigint };
  r: bigint;
  G1: Group;
  G2: Group;
}

/** The scalars of a section, and the group they multiply. */
type Section = [id: number, group: Group, scalars: bigint[]];

const WINDOW = 8;

/** Multiplies a group's generator, from a table of its multiples. */
async function generatorTimes(
  G: Group,
): Promise<(scalars: bigint[]) => Promise<Uint8Array>> {
  const size = G.F.n8 * 2;
  const perWindow = 2 ** WINDOW - 1;
  const windows = Math.ceil(256 / WINDOW);
  const multiples = new Uint8Array(windows * perWindow * G.F.n8 * 3);
  let base = G.g;
  for (let w = 0; w < windows; w++) {
    let point = G.add(G.zero, base);
    for (let i = 0; i < perWindow; i++) {
      multiples.set(point, (w * perWindow + i) * G.F.n8 * 3);
      point = G.add(point, base);
    }
    base = G.toAffine(point);
  }
  // Affine ones are faster to add.
  const table = await G.batchToAffine(multiples);
  const times = (scalar: bigint) => {
    let sum = G.zero;
    for (let w = 0, rest = scalar; rest > 0n; w++, rest >>= BigInt(WINDOW)) {
      const digit = Number(rest & BigInt(perWindow));
      if (digit === 0) continue;
      const at = (w * perWindow + digit - 1) * size;
      sum = G.add(sum, table.subarray(at, at + size));
    }
    return sum;
  };
  return (scalars) => {
    const points = new Uint8Array(scalars.length * G.F.n8 * 3);
    scalars.forEach((scalar, i) => {
      points.set(times(scalar), i * G.F.n8 * 3);
    });
    return G.batchToAffine(points);
  };
}

export async function buildDevPtau(
  curve: unknown,
  power: number,
  random: () => bigint = randomScalar,
): Promise<Uint8Array> {
  const { q, r, F1, Fr, G1, G2 } = curve as Curve;
  const mod = (a: bigint) => ((a % r) + r) % r;
  const inverse = (a: bigint): bigint => {
    let [x, y, u, v] = [mod(a), r, 1n, 0n];
    while (x !== 0n) {
      const k = y / x;
      [x, y, u, v] = [y - k * x, x, v - k * u, u];
    }
    return mod(v);
  };
  const [tau, alpha, beta] = [random(), random(), random()].map(mod);
  const times = (by: bigint, scalars: bigint[]) =>
    scalars.map((s) => mod(by * s));

  const n = 2 ** power;
  const powers: bigint[] = [];
  for (let i = 0, t = 1n; i < 2 * n; i++, t = mod(t * tau)) powers.push(t);

  /** The Lagrange polynomials of the domain of 2^p, at tau: each is
   *  `(tau^m - 1) / m * w^i / (tau - w^i)`. */
  const lagrange = (p: number): bigint[] => {
    const m = 2 ** p;
    const w = Fr.toObject(Fr.w[p]);
    const roots: bigint[] = [];
    for (let i = 0, x = 1n; i < m; i++, x = mod(x * w)) roots.push(x);
    // One inversion for all of them.
    const before: bigint[] = [];
    let product = 1n;
    for (const root of roots) {
      before.push(product);
      product = mod(product * (tau - root));
    }
    if (product === 0n) throw new Error("the secret is a root of unity");
    const scale = mod((mod(powers[m - 1] * tau) - 1n) * inverse(BigInt(m)));
    let left = inverse(product);
    const values = new Array<bigint>(m);
    for (let i = m - 1; i >= 0; i--) {
      values[i] = mod(mod(scale * roots[i]) * mod(left * before[i]));
      left = mod(left * (tau - roots[i]));
    }
    return values;
  };
  const levels = Array.from({ length: power + 1 }, (_, p) => lagrange(p));
  const all = levels.flat();
  // The file has one power of tau less than the largest domain takes: its
  // polynomials are without their last term, `tau^(m-1) / m * w^i`.
  const m = 2 * n;
  const w = Fr.toObject(Fr.w[power + 1]);
  let last = mod(powers[m - 1] * inverse(BigInt(m)));
  const largest = lagrange(power + 1).map((value) => {
    const without = mod(value - last);
    last = mod(last * w);
    return without;
  });

  const tauG1 = powers.slice(0, 2 * n - 1);
  const tauN = powers.slice(0, n);
  const sections: Section[] = [
    [2, G1, tauG1],
    [3, G2, tauN],
    [4, G1, times(alpha, tauN)],
    [5, G1, times(beta, tauN)],
    [6, G2, [beta]],
    [12, G1, [...all, ...largest]],
    [13, G2, all],
    [14, G1, times(alpha, all)],
    [15, G1, times(beta, all)],
  ];

  const header = new Uint8Array(4 + F1.n8 + 8);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, F1.n8, true);
  for (let i = 0, rest = q; i < F1.n8; i++, rest >>= 8n)
    header[4 + i] = Number(rest & 0xffn);
  headerView.setUint32(4 + F1.n8, power, true);
  headerView.setUint32(8 + F1.n8, power, true);

  const multiply = new Map<Group, (s: bigint[]) => Promise<Uint8Array>>([
    [G1, await generatorTimes(G1)],
    [G2, await generatorTimes(G2)],
  ]);
  const parts: [number, Uint8Array][] = [
    [1, header],
    // No contributions.
    [7, new Uint8Array(4)],
  ];
  for (const [id, group, scalars] of sections)
    parts.push([id, await multiply.get(group)!(scalars)]);
  parts.sort(([a], [b]) => a - b);

  const file = new Uint8Array(
    12 + parts.reduce((total, [, data]) => total + 12 + data.length, 0),
  );
  const view = new DataView(file.buffer);
  file.set(new TextEncoder().encode("ptau"));
  view.setUint32(4, 1, true);
  view.setUint32(8, parts.length, true);
  let at = 12;
  for (const [id, data] of parts) {
    view.setUint32(at, id, true);
    view.setBigUint64(at + 4, BigInt(data.length), true);
    file.set(data, at + 12);
    at += 12 + data.length;
  }
  return file;
}

/** 384 random bits: reduced, they favour no scalar. */
function randomScalar(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  return bytes.reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
}
