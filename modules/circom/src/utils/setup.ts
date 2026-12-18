/**
 * In-place trusted setups for `@circom:*` and `circom:prove --circom`.
 *
 * groth16 setups are DEV-ONLY: the circuit-specific phase 2 runs on the
 * spot with no ceremony, so anyone can reproduce it and forge proofs —
 * every groth16 entry point logs that warning. plonk/fflonk setups are
 * deterministic (no circuit-specific ceremony exists to fake): their
 * security reduces to the powers-of-tau alone, so with a real ptau (the
 * auto-downloaded Hermez files, ideally integrity-pinned) they are
 * production-grade.
 *
 * The powers-of-tau either comes from the public Hermez ceremony files
 * (auto-sized to the circuit, downloaded on first use), a caller URL, or
 * is generated locally (`ptau:dev`, small circuits only — dev-only for
 * every system, since a local ptau is itself unceremonied).
 *
 * The setup cache is keyed by (compileKey, ptau spec, system), so the
 * verifier a script deploys and the zkey the same script proves with are
 * guaranteed to match within a session.
 */
import { downloadProgress, ErrorException, words } from "@evmcrispr/sdk";
import { compileCircomCached } from "./circom";
import { parseZkeyProtocol } from "./proof";
import {
  type FetchContext,
  fetchArtifact,
  getBn128,
  loadSnarkjs,
  type MemFile,
  type ProofSystem,
} from "./snarkjs";
import {
  FFLONK_VERIFIER_TEMPLATE,
  GROTH16_VERIFIER_TEMPLATE,
  PLONK_VERIFIER_TEMPLATE,
} from "./verifier-template";

export type PtauSpec =
  | { kind: "dev" }
  | { kind: "url"; url: string }
  | { kind: "auto" };

export interface SetupOptions {
  ptau: PtauSpec;
  system: ProofSystem;
}

/** Cap for locally generated ptau (preparePhase2 gets slow beyond this). */
export const DEV_PTAU_MAX_POWER = 12;
/** Cap for auto-downloaded hez ptau (larger files are unreasonable in-browser). */
export const AUTO_PTAU_MAX_POWER = 16;

const PROOF_SYSTEMS: ProofSystem[] = ["groth16", "plonk", "fflonk"];

const HEZ_PTAU_BASE = "https://storage.googleapis.com/zkevm/ptau";

export function hezPtauUrl(power: number): string {
  return `${HEZ_PTAU_BASE}/powersOfTau28_hez_final_${String(power).padStart(2, "0")}.ptau`;
}

/**
 * Build setup options from the helpers' `ptau:` / `system:` named args —
 * same value specs as the `--ptau` / `--system` command opts.
 */
export function buildCircomSetupOptions(args: {
  ptau?: unknown;
  system?: unknown;
}): SetupOptions {
  const options: SetupOptions = { ptau: { kind: "auto" }, system: "groth16" };
  if (args.system !== undefined) {
    options.system = parseSystemValue(String(args.system));
  }
  if (args.ptau !== undefined) {
    const ptau = parsePtauValue(String(args.ptau));
    if (!ptau) {
      throw new ErrorException(
        `@circom:circom: invalid ptau "${String(args.ptau)}" — supported: ptau:dev, ptau:<url>`,
      );
    }
    options.ptau = ptau;
  }
  return options;
}

/** Parse a `--ptau` value (`dev` or a URL); undefined → auto. */
export function parsePtauValue(
  value: string | undefined,
): PtauSpec | undefined {
  if (value === undefined) return undefined;
  if (value === "dev") return { kind: "dev" };
  if (/^(https?|ipfs):\/\//.test(value)) return { kind: "url", url: value };
  return undefined;
}

/** Parse a `--system` / `system:` value. */
export function parseSystemValue(value: string): ProofSystem {
  if ((PROOF_SYSTEMS as string[]).includes(value)) {
    return value as ProofSystem;
  }
  throw new ErrorException(
    `@circom:circom: unknown proof system "${value}" — supported: ${PROOF_SYSTEMS.join(", ")}`,
  );
}

/** Smallest power p with 2^p >= constraints, plus setup headroom. */
export function ptauPowerFor(constraints: number, minimum: number): number {
  return Math.max(minimum, Math.ceil(Math.log2(Math.max(constraints, 1))) + 1);
}

const devPtauCache = new Map<number, Promise<Uint8Array>>();

function devPtau(power: number, ctx: FetchContext): Promise<Uint8Array> {
  let cached = devPtauCache.get(power);
  if (!cached) {
    cached = devPtauFresh(power, ctx);
    devPtauCache.set(power, cached);
    cached.catch(() => devPtauCache.delete(power));
  }
  return cached;
}

async function devPtauFresh(
  power: number,
  ctx: FetchContext,
): Promise<Uint8Array> {
  const snarkjs = await loadSnarkjs();
  const curve = await getBn128();
  ctx.report?.busy("Generating a local powers of tau");
  const ptau0: MemFile = { type: "mem" };
  const ptau1: MemFile = { type: "mem" };
  const ptauFinal: MemFile = { type: "mem" };
  await snarkjs.powersOfTau.newAccumulator(curve, power, ptau0);
  await snarkjs.powersOfTau.contribute(
    ptau0,
    ptau1,
    "evmcrispr dev setup",
    randomEntropy(),
  );
  await snarkjs.powersOfTau.preparePhase2(ptau1, ptauFinal);
  return ptauFinal.data as Uint8Array;
}

export async function getPtau(
  spec: PtauSpec,
  constraints: number,
  system: ProofSystem,
  ctx: FetchContext,
): Promise<Uint8Array> {
  if (spec.kind === "url") {
    return fetchPtau(spec.url, ctx);
  }
  if (spec.kind === "dev") {
    // plonk/fflonk pad tiny circuits into larger domains — below 2^4 the
    // snarkjs setup emits a malformed (untrimmed) zkey.
    const power = ptauPowerFor(constraints, system === "groth16" ? 2 : 4);
    if (power > DEV_PTAU_MAX_POWER) {
      throw new ErrorException(
        `@circom:circom: circuit too large for ptau:dev (${constraints} constraints needs a 2^${power} ptau, local cap is 2^${DEV_PTAU_MAX_POWER}) — pass ptau:<url> or omit the option to auto-download one`,
      );
    }
    return devPtau(power, ctx);
  }
  const power = ptauPowerFor(constraints, 8);
  if (power > AUTO_PTAU_MAX_POWER) {
    throw new ErrorException(
      `@circom:circom: circuit too large for an in-place setup (${constraints} constraints needs a 2^${power} ptau) — build the zkey offline and use --wasm/--zkey`,
    );
  }
  return fetchPtau(hezPtauUrl(power), ctx);
}

function fetchPtau(url: string, ctx: FetchContext): Promise<Uint8Array> {
  const download = downloadProgress(
    ctx.report,
    "Downloading the powers of tau",
  );
  return fetchArtifact(url, "ptau", { ...ctx, onBytes: download() });
}

function randomEntropy(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface SetupResult {
  zkey: Uint8Array;
  verifierSource: string;
  /** Verification key JSON (zKey.exportVerificationKey), for @circom:verify. */
  vkeyJson: string;
}

const VERIFIER_TEMPLATES: Record<ProofSystem, string> = {
  groth16: GROTH16_VERIFIER_TEMPLATE,
  plonk: PLONK_VERIFIER_TEMPLATE,
  fflonk: FFLONK_VERIFIER_TEMPLATE,
};

const setupCache = new Map<string, Promise<SetupResult>>();

/**
 * Compile + set up a circuit, cached on (source, ptau spec, system). Both
 * `@circom:*` and `circom:prove --circom` resolve through here.
 */
export function setupCached(
  sourceArg: string,
  options: SetupOptions,
  ctx: FetchContext,
): Promise<SetupResult> {
  const specString =
    options.ptau.kind === "url" ? options.ptau.url : options.ptau.kind;
  const doSetup = async (): Promise<SetupResult> => {
    const compiled = await compileCircomCached(sourceArg, ctx);
    const key = `${compiled.compileKey}\0${specString}\0${options.system}`;
    let cached = setupCache.get(key);
    if (!cached) {
      cached = setupFresh(compiled.r1cs, options, compiled.constraints, ctx);
      setupCache.set(key, cached);
      cached.catch(() => setupCache.delete(key));
    }
    return cached;
  };
  return doSetup();
}

async function setupFresh(
  r1cs: Uint8Array,
  options: SetupOptions,
  constraints: number,
  ctx: FetchContext,
): Promise<SetupResult> {
  const ptau = await getPtau(options.ptau, constraints, options.system, ctx);
  const snarkjs = await loadSnarkjs();
  const zkeyFinal: MemFile = { type: "mem" };

  if (options.system === "groth16") {
    ctx.report?.warn(
      "circom setup: DEV-ONLY groth16 setup — anyone can reproduce it and forge proofs; never guard real value with this verifier (plonk setups need no ceremony: system:plonk)",
    );
    ctx.report?.busy("Running the groth16 setup");
    const zkey0: MemFile = { type: "mem" };
    await snarkjs.zKey.newZKey(
      { type: "mem", data: r1cs },
      { type: "mem", data: ptau },
      zkey0,
    );
    await snarkjs.zKey.contribute(
      zkey0,
      zkeyFinal,
      "evmcrispr dev setup",
      randomEntropy(),
    );
  } else {
    if (options.ptau.kind === "dev")
      ctx.report?.warn(
        words`circom setup: DEV-ONLY ${options.system} setup — its powers-of-tau were generated here; never guard real value with this verifier (omit ptau:dev to use a public one)`,
      );
    ctx.report?.busy(words`Running the ${options.system} setup`);
    const setup = snarkjs[options.system].setup;
    if (!setup) {
      throw new ErrorException(
        `@circom:circom: snarkjs has no ${options.system} setup`,
      );
    }
    try {
      await setup(
        { type: "mem", data: r1cs },
        { type: "mem", data: ptau },
        zkeyFinal,
      );
    } catch (err) {
      throw new ErrorException(
        `@circom:circom: ${options.system} setup failed — ${(err as Error).message ?? err}. ${options.system} domains can exceed the r1cs constraint count; try a larger ptau via ptau:<url>`,
      );
    }
  }

  // Sanity-check the produced zkey: an undersized ptau can make the
  // snarkjs setups emit malformed output instead of throwing.
  try {
    parseZkeyProtocol(zkeyFinal.data as Uint8Array);
  } catch {
    throw new ErrorException(
      `@circom:circom: the ${options.system} setup produced a malformed zkey — usually an undersized powers-of-tau; try a larger one via ptau:<url>`,
    );
  }

  const vkey = await snarkjs.zKey.exportVerificationKey(zkeyFinal);
  const verifierSource = await renderVerifier(
    vkey as Record<string, unknown>,
    options.system,
  );
  return {
    zkey: zkeyFinal.data as Uint8Array,
    verifierSource,
    vkeyJson: JSON.stringify(vkey),
  };
}

interface EjsModule {
  render(template: string, data: Record<string, unknown>): string;
}

let ejsPromise: Promise<EjsModule> | undefined;

/**
 * snarkjs's browser build stubs ejs with an empty object, so its
 * `exportSolidityVerifier` only works under node — render the vendored
 * templates ourselves. ejs's own browser bundle (a plain UMD with no
 * fs/path dependency) works in every environment.
 */
function loadEjs(): Promise<EjsModule> {
  if (!ejsPromise) {
    ejsPromise = import("ejs/ejs.js").then(
      (m) => (m as { default?: EjsModule }).default ?? (m as EjsModule),
    );
    ejsPromise.catch(() => {
      ejsPromise = undefined;
    });
  }
  return ejsPromise;
}

/**
 * Render the Solidity verifier from an exported verification key —
 * equivalent to snarkjs's exportSolidityVerifier, including the fflonk
 * root precomputation it performs before templating.
 */
export async function renderVerifier(
  vkey: Record<string, unknown>,
  system: ProofSystem,
): Promise<string> {
  const vk = { ...vkey };
  if (system === "fflonk") {
    // Precompute w3_2, w4_2, w4_3 and w8_1..w8_7 (snarkjs
    // fflonkExportSolidityVerifier parity). vkey scalars are stringified
    // field elements: from = Fr.fromObject(BigInt(s)), to = Fr.toObject().
    const curve = (await getBn128()) as {
      Fr: {
        one: unknown;
        square(a: unknown): unknown;
        mul(a: unknown, b: unknown): unknown;
        fromObject(o: bigint): unknown;
        toObject(a: unknown): bigint;
      };
    };
    const Fr = curve.Fr;
    const fromVkey = (s: unknown) => Fr.fromObject(BigInt(s as string));
    const toVkey = (v: unknown) => Fr.toObject(v).toString();
    vk.w3_2 = toVkey(Fr.square(fromVkey(vk.w3)));
    const w4 = fromVkey(vk.w4);
    vk.w4_2 = toVkey(Fr.square(w4));
    vk.w4_3 = toVkey(Fr.mul(Fr.square(w4), w4));
    const w8 = fromVkey(vk.w8);
    let acc = Fr.one;
    for (let i = 1; i < 8; i++) {
      acc = Fr.mul(acc, w8);
      vk[`w8_${i}`] = toVkey(acc);
    }
  }
  const ejs = await loadEjs();
  return ejs.render(VERIFIER_TEMPLATES[system], vk);
}
