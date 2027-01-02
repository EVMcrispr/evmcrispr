import {
  artifactName,
  defineCommand,
  downloadProgress,
  ErrorException,
  phrase,
  text,
} from "@evmcrispr/sdk";
import type Circom from "..";
import { circuitName, compileCircomCached } from "../utils/circom";
import { parseZkeyProtocol } from "../utils/proof";
import { parsePtauValue, parseSystemValue, setupCached } from "../utils/setup";
import { fetchArtifact, fullProve, parseProveInputs } from "../utils/snarkjs";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Witness generation and proving artifacts are build-time operations.",
  },
  name: "prove",
  description:
    "Generate a proof with snarkjs (groth16, plonk or fflonk) and bind the result (proof + public signals, as JSON) to <variable>. Prove from pre-built artifacts (--wasm/--zkey, system auto-detected from the zkey) or compile a circuit in-place (--circom; groth16 setups are DEV-ONLY, plonk/fflonk are deterministic). Read the verifier-call arguments back with @circom:proof.",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the proof JSON string to",
    },
  ],
  opts: [
    {
      name: "wasm",
      type: "string",
      description: "URL (http(s):// or ipfs://) of the compiled circuit WASM",
    },
    {
      name: "zkey",
      type: "string",
      description:
        "URL (http(s):// or ipfs://) of the final Groth16 proving key (.zkey)",
    },
    {
      name: "circom",
      type: "string",
      description:
        "circom source (or URL) to compile and set up in-place instead of --wasm/--zkey — DEV-ONLY trusted setup, never for production proofs",
    },
    {
      name: "ptau",
      type: "string",
      description:
        "Powers-of-tau for the in-place setup: dev (generate locally) or a ptau URL (default: auto-download a hez file sized to the circuit); only valid with --circom",
    },
    {
      name: "system",
      type: "string",
      description:
        "Proof system for the in-place setup: groth16 (default, DEV-ONLY), plonk or fflonk (deterministic); only valid with --circom (pre-built zkeys carry their system)",
    },
    {
      name: "inputs",
      type: ["record", "string"],
      description:
        "Circuit input signals: a record like [a:3 b:11] (equivalently [[a 3] [b 11]]; nest values for array signals), or a JSON object string",
    },
  ],
  async run(module: Circom, { variable }, { opts, report }) {
    if (opts.circom?.value !== undefined) {
      if (opts.wasm?.value !== undefined || opts.zkey?.value !== undefined) {
        throw new ErrorException(
          "circom:prove: --circom is mutually exclusive with --wasm/--zkey — it compiles and sets up the circuit in-place",
        );
      }
    } else {
      if (opts.ptau?.value !== undefined) {
        throw new ErrorException("circom:prove: --ptau requires --circom");
      }
      if (opts.system?.value !== undefined) {
        throw new ErrorException(
          "circom:prove: --system requires --circom — pre-built zkeys carry their proof system",
        );
      }
      const missing = (["wasm", "zkey"] as const).filter(
        (name) => opts[name] === undefined,
      );
      if (missing.length) {
        throw new ErrorException(
          `circom:prove: ${missing.map((name) => `--${name}`).join(", ")} ${missing.length > 1 ? "are" : "is"} required (or use --circom)`,
        );
      }
    }
    if (opts.inputs === undefined) {
      throw new ErrorException("circom:prove: --inputs is required");
    }
    const inputs = parseProveInputs(opts.inputs);

    const base = {
      fetchIpfs: (cidPath: string) => module.ipfsResolver.bytes(cidPath),
    };
    const ptau = parsePtauValue(opts.ptau?.value) ?? { kind: "auto" as const };
    if (opts.ptau?.value !== undefined && ptau.kind === "auto") {
      throw new ErrorException(
        `circom:prove: --ptau must be "dev" or a http(s)/ipfs URL, got ${opts.ptau?.value}`,
      );
    }
    const inPlaceSystem =
      opts.system?.value !== undefined
        ? parseSystemValue(String(opts.system?.value))
        : "groth16";

    const name =
      opts.circom?.value !== undefined
        ? circuitName(String(opts.circom?.value))
        : artifactName(String(opts.wasm?.value));
    const task = report
      .task(
        phrase("Prove $circuit with Circom", { circuit: name ?? "a circuit" }),
      )
      .plan([{ title: "prepare the circuit" }, { title: "prove it" }]);
    const { wasm, zkey, system } = await task.work(
      "prepare the circuit",
      async (busy) => {
        const ctx = { ...base, report: { ...report, busy } };
        if (opts.circom?.value !== undefined) {
          busy("Preparing the circuit");
          const source = String(opts.circom?.value);
          const [compiled, setup] = await Promise.all([
            compileCircomCached(source, ctx),
            setupCached(source, { ptau, system: inPlaceSystem }, ctx),
          ]);
          return {
            wasm: compiled.wasm,
            zkey: setup.zkey,
            system: inPlaceSystem,
          };
        }
        busy("Fetching the circuit artifacts");

        const download = downloadProgress(
          ctx.report,
          "Fetching the circuit artifacts",
        );
        const [wasm, zkey] = await Promise.all([
          fetchArtifact(opts.wasm!.value, "wasm", {
            ...ctx,
            onBytes: download(),
          }),
          fetchArtifact(opts.zkey!.value, "zkey", {
            ...ctx,
            onBytes: download(),
          }),
        ]);
        return { wasm, zkey, system: parseZkeyProtocol(zkey) };
      },
    );

    const { proof, publicSignals } = await task.work(
      "prove it",
      (busy) => {
        busy("Generating the proof. Large circuits take a while");
        return fullProve(system, inputs, wasm, zkey).catch((err) => {
          throw new ErrorException(
            `circom:prove: proving failed — ${(err as Error).message ?? err}`,
          );
        });
      },
      {
        failed: (reason) =>
          /assert failed/i.test(reason)
            ? "The inputs do not satisfy the circuit"
            : undefined,
      },
    );

    module.setVariable(
      variable,
      text(JSON.stringify({ proof, publicSignals })),
    );
    const count = publicSignals.length;
    task.done(
      phrase("Proof generated with $count public signal$plural", {
        count,
        plural: count === 1 ? "" : "s",
      }),
    );
  },
});
