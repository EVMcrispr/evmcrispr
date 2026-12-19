import {
  artifactName,
  BindingsSpace,
  defineCommand,
  downloadProgress,
  ErrorException,
  fetchArtifact,
  outsideText,
  words,
} from "@evmcrispr/sdk";
import type Noir from "..";
import {
  type Oracle,
  parseOracleValue,
  proveUltraHonk,
} from "../utils/barretenberg";
import { parseNoirInputs } from "../utils/inputs";
import {
  artifactCompileKey,
  compileNoirCached,
  parseArtifactJson,
} from "../utils/noir";

/** The words of a failed `assert`, with its message when it has one. */
function unsatisfied(message: string): string | undefined {
  const failed = message.match(
    /Circuit execution failed: (.*)|Cannot satisfy constraint/s,
  );
  if (!failed) return undefined;
  const text = "The inputs do not satisfy the circuit";
  return failed[1] ? `${text}: ${outsideText(failed[1])}` : text;
}

export default defineCommand<Noir>({
  smartSupport: {
    kind: "static",
    reason:
      "Witness generation and proving artifacts are build-time operations.",
  },
  name: "prove",
  description:
    "Generate an UltraHonk proof with Barretenberg and bind the result (proof + public inputs, as JSON) to <variable>. Compile Noir source in-place (--noir) or prove from a pre-built compiled-program artifact (--artifact). Defaults to the keccak transcript so proofs verify on-chain against the @noir:verifier contract; read the verifier-call arguments back with @noir:proof.",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the proof JSON string to",
    },
  ],
  opts: [
    {
      name: "noir",
      type: "string",
      description:
        "Noir source (or a http(s)/ipfs URL) to compile in-place instead of --artifact — single-file circuits with the stdlib only",
    },
    {
      name: "artifact",
      type: "string",
      description:
        "URL (http(s):// or ipfs://) of a compiled Noir program artifact (nargo target/*.json or @noir:compile output); supports a #sha256=0x… integrity pin",
    },
    {
      name: "oracle",
      type: "string",
      description:
        "Proof transcript: keccak (default; verifiable on-chain by the @noir:verifier contract) or poseidon (bb's native transcript, off-chain use only)",
    },
    {
      name: "inputs",
      type: "any",
      description:
        "Circuit inputs: an entries array like [[x 3] [y 11]] (nest values for array inputs), or a JSON object string (required for struct inputs)",
    },
  ],
  async run(module, { variable }, { opts, report }) {
    if (opts.noir !== undefined && opts.artifact !== undefined) {
      throw new ErrorException(
        "noir:prove: --noir is mutually exclusive with --artifact",
      );
    }
    if (opts.noir === undefined && opts.artifact === undefined) {
      throw new ErrorException("noir:prove: --noir or --artifact is required");
    }
    if (opts.inputs === undefined) {
      throw new ErrorException("noir:prove: --inputs is required");
    }
    const inputs = parseNoirInputs(opts.inputs);
    const oracle: Oracle =
      opts.oracle !== undefined
        ? parseOracleValue(String(opts.oracle))
        : "keccak";

    const fetchIpfs = (cidPath: string) => module.ipfsResolver.bytes(cidPath);

    // A program is always `main`: only its file can name it.
    const name = artifactName(String(opts.artifact ?? opts.noir));
    const task = report
      .task(words`Prove ${name ?? "a circuit"} with Noir`)
      .plan([{ title: "prepare the circuit" }, { title: "prove it" }]);
    const { program, compileKey } = await task.work(
      "prepare the circuit",
      async (busy) => {
        const ctx = { fetchIpfs, report: { ...report, busy } };
        if (opts.noir !== undefined) {
          busy("Compiling the circuit");
          return compileNoirCached(String(opts.noir), ctx);
        }
        busy("Fetching the circuit artifact");
        const download = downloadProgress(
          ctx.report,
          "Fetching the circuit artifact",
        );
        const bytes = await fetchArtifact(String(opts.artifact), "artifact", {
          ...ctx,
          onBytes: download(),
          errorPrefix: "noir:prove: ",
        });
        const json = new TextDecoder().decode(bytes);
        return {
          program: parseArtifactJson(json, "noir:prove: --artifact"),
          compileKey: artifactCompileKey(json),
        };
      },
    );

    const { proof, publicInputs } = await task.work(
      "prove it",
      (busy) =>
        proveUltraHonk(compileKey, program, inputs, oracle, {
          fetchIpfs,
          report: { ...report, busy },
        }),
      { failed: unsatisfied },
    );

    module.bindingsManager.setBinding(
      variable,
      JSON.stringify({ proof, publicInputs, oracle }),
      BindingsSpace.USER,
      true,
      undefined,
      true,
    );
    const count = publicInputs.length;
    task.done(
      words`Proof generated with ${count} public input${count === 1 ? "" : "s"}`,
    );
  },
});
