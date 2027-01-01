import { dataOf } from "@evmcrispr/sdk";
import { defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import { parseProofJson } from "../utils/proof";
import {
  parseGroupId,
  requireSemaphore,
  SEMAPHORE_ABI,
} from "../utils/semaphore";

export default defineValueHelper({
  name: "verify",
  description:
    "Check a Semaphore membership proof against a group with the contract's view verifier: no transaction and no nullifier recording.",
  compileDescription:
    "The proof JSON must be known when the script is built. The group id and state may both be read when the assertion runs.",
  returnType: "bool",
  batchable: false,
  args: [
    {
      name: "proof",
      type: "string",
      description: "Proof JSON from semaphore:prove",
    },
    { name: "group", type: "number", description: "Group id" },
  ],
  fixed: ["proof"],
  resolve: { group: (value) => parseGroupId(value) },
  value: async ({ proof, group }, module) => {
    const { address } = await requireSemaphore(module);
    const p = parseProofJson(proof.value);
    return read(address, SEMAPHORE_ABI, "verifyProof", [
      group,
      dataOf([
        p.merkleTreeDepth,
        p.merkleTreeRoot,
        p.nullifier,
        p.message,
        p.scope,
        p.points,
      ]),
    ]);
  },
});
