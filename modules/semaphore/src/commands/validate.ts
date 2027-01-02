import { defineCommand, encodeAction, Num, phrase } from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type Semaphore from "..";
import { parseProofJson } from "../utils/proof";
import { parseGroupId, requireSemaphore } from "../utils/semaphore";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "validate",
  description:
    "Validate a Semaphore membership proof on-chain. The contract records the nullifier, so a second proof with the same identity and scope reverts.",
  args: [
    {
      name: "proof",
      type: "string",
      description: "Proof JSON from semaphore:prove",
    },
    { name: "for", type: "keyword" },
    { name: "group", type: "number", runtime: true, description: "Group id" },
  ],
  async run(module: Semaphore, { proof: { value: proof }, group }, { report }) {
    const { address } = await requireSemaphore(module);
    const parsed = parseProofJson(proof);
    return report
      .task(phrase("Validate a proof for group $group", { group }))
      .send(
        "validate the proof",
        encodeAction(
          address,
          "validateProof(uint256,(uint256,uint256,uint256,uint256,uint256,uint256[8]))",
          [
            isRuntimeValue(group) ? group : Num.fromBigInt(parseGroupId(group)),
            [
              Num.fromBigInt(parsed.merkleTreeDepth),
              Num.fromBigInt(parsed.merkleTreeRoot),
              Num.fromBigInt(parsed.nullifier),
              Num.fromBigInt(parsed.message),
              Num.fromBigInt(parsed.scope),
              parsed.points.map(Num.fromBigInt),
            ],
          ],
        ),
        { noun: "validation" },
      );
  },
});
