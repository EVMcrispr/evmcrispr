import {
  fetchArtifact,
  fullProve,
  leanProof,
  loadPoseidon2,
  parseFieldInput,
} from "@evmcrispr/module-circom";
import {
  BindingsSpace,
  defineCommand,
  downloadProgress,
  ErrorException,
  words,
} from "@evmcrispr/sdk";
import type Semaphore from "..";
import { getGroupMembers } from "../utils/members";
import {
  artifactUrls,
  buildProofJson,
  hashSignal,
  packPoints,
  parseSignalValue,
} from "../utils/proof";
import { parseGroupId, readSemaphore } from "../utils/semaphore";

export default defineCommand<Semaphore>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "prove",
  description:
    "Prove membership in a Semaphore group anonymously, signaling a message nullified per scope, and bind the proof JSON to <variable>. Uses the production ceremony artifacts for the group's tree depth. Requires an identity derived this session (semaphore:identity).",
  batchable: false,
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the proof JSON to",
    },
  ],
  opts: [
    {
      name: "group",
      type: "number",
      description: "Group id to prove membership in",
    },
    {
      name: "message",
      type: "any",
      description: "Message (number, hex or string) the proof signals",
    },
    {
      name: "scope",
      type: "any",
      description:
        "Scope (external nullifier) — one accepted proof per identity per scope",
    },
    {
      name: "identity",
      type: "number",
      description:
        "Identity commitment to prove with (default: the only identity of this session)",
    },
  ],
  async run(module, { variable }, { opts, report }) {
    const missing = ["group", "message", "scope"].filter(
      (name) => opts[name] === undefined,
    );
    if (missing.length) {
      throw new ErrorException(
        `semaphore:prove: ${missing.map((name) => `--${name}`).join(", ")} ${missing.length > 1 ? "are" : "is"} required`,
      );
    }
    const groupId = parseGroupId(opts.group);
    const rawMessage = parseSignalValue(opts.message, "message");
    const rawScope = parseSignalValue(opts.scope, "scope");
    const identity = module.requireIdentity(
      opts.identity !== undefined
        ? parseFieldInput(opts.identity, "identity")
        : undefined,
    );

    const task = report
      .task(words`Prove membership of group ${groupId}`)
      .plan([
        { title: "read the group" },
        { title: "fetch the circuit" },
        { title: "prove it" },
      ]);
    const h = await loadPoseidon2();
    const { depth, siblings, pathIndex } = await task.work(
      "read the group",
      async (busy) => {
        busy("Reading the group's members");
        const members = await getGroupMembers(module, groupId, h, {
          ...report,
          busy,
        });
        const index = members.indexOf(identity.commitment);
        if (index === -1) {
          throw new ErrorException(
            `semaphore: commitment ${identity.commitment} is not a member of group ${groupId}`,
          );
        }
        const depth = Math.max(
          Number(await readSemaphore(module, "getMerkleTreeDepth", [groupId])),
          1,
        );
        return { depth, ...leanProof(members, index, h) };
      },
    );

    const urls = artifactUrls(depth);
    const [wasm, zkey] = await task.work("fetch the circuit", (busy) => {
      busy("Fetching the circuit artifacts");
      const ctx = {
        report: { ...report, busy },
        fetchIpfs: (cidPath: string) => module.ipfsResolver.bytes(cidPath),
      };
      const download = downloadProgress(
        ctx.report,
        "Fetching the circuit artifacts",
      );
      return Promise.all([
        fetchArtifact(urls.wasm, "semaphore wasm", {
          ...ctx,
          onBytes: download(),
        }),
        fetchArtifact(urls.zkey, "semaphore zkey", {
          ...ctx,
          onBytes: download(),
        }),
      ]);
    });

    const { proof, publicSignals } = await task.work(
      "prove it",
      async (busy) => {
        busy("Generating the membership proof");
        const hashedScope = hashSignal(rawScope);
        const result = await fullProve(
          "groth16",
          {
            secret: identity.secretScalar.toString(),
            merkleProofLength: siblings.length.toString(),
            merkleProofIndex: pathIndex.toString(),
            merkleProofSiblings: [
              ...siblings,
              ...Array.from({ length: depth - siblings.length }, () => 0n),
            ].map(String),
            message: hashSignal(rawMessage).toString(),
            scope: hashedScope.toString(),
          },
          wasm,
          zkey,
        ).catch((err) => {
          throw new ErrorException(
            `semaphore:prove: proving failed — ${(err as Error).message ?? err}`,
          );
        });

        // Sanity: the circuit outputs [merkleRoot, nullifier] — they must
        // match the reconstructed tree and the locally derived nullifier.
        const [root, nullifier] = result.publicSignals;
        if (
          BigInt(root) !== (await readRoot(module, groupId)) ||
          BigInt(nullifier) !== h(hashedScope, identity.secretScalar)
        ) {
          throw new ErrorException(
            "semaphore:prove: proof public signals do not match the group state — retry (the group may have changed mid-proof)",
          );
        }
        return result;
      },
    );

    module.bindingsManager.setBinding(
      variable,
      buildProofJson({
        merkleTreeDepth: BigInt(depth),
        merkleTreeRoot: BigInt(publicSignals[0]),
        nullifier: BigInt(publicSignals[1]),
        message: rawMessage,
        scope: rawScope,
        points: packPoints(proof),
      }),
      BindingsSpace.USER,
      true,
      undefined,
      true,
    );
    task.done("Membership proof generated");
  },
});

async function readRoot(module: Semaphore, groupId: bigint): Promise<bigint> {
  return readSemaphore(module, "getMerkleTreeRoot", [groupId]);
}
