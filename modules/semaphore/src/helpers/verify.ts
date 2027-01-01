import { defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import type Semaphore from "..";
import { parseProofJson } from "../utils/proof";
import {
  parseGroupId,
  requireSemaphore,
  SEMAPHORE_ABI,
} from "../utils/semaphore";

export default defineValueHelper<Semaphore>({
  name: "verify",
  description:
    "Check a Semaphore membership proof against a group with the contract's view verifier: no transaction and no nullifier recording.",
  compileDescription:
    "The proof and group id are taken as constants; validity is judged against the group's state when the assertion runs, so a root rotation flips the answer.",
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
  fixed: ["proof", "group"],
  value: async ({ proof, group }, module) => {
    const { address } = await requireSemaphore(module);
    const p = parseProofJson(proof);
    return read(address, SEMAPHORE_ABI, "verifyProof", [
      parseGroupId(group),
      [
        p.merkleTreeDepth,
        p.merkleTreeRoot,
        p.nullifier,
        p.message,
        p.scope,
        p.points,
      ],
    ]);
  },
});
