import {
  leanProof,
  loadPoseidon2,
  parseFieldInput,
} from "@evmcrispr/module-circom";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  Num,
  phrase,
} from "@evmcrispr/sdk";
import type Semaphore from "..";
import { getGroupMembers } from "../utils/members";
import { parseGroupId, requireSemaphore } from "../utils/semaphore";

export default defineCommand<Semaphore>({
  smartSupport: {
    kind: "static",
    reason:
      "A concrete identity and group are needed to reconstruct the Merkle proof.",
  },
  name: "remove-member",
  description:
    "Remove an identity commitment from a Semaphore group (the leaf becomes 0; the tree keeps its size). Computes the required Merkle siblings from the reconstructed member set — they go stale if the group changes before execution.",
  args: [
    {
      name: "commitment",
      type: "number",
      description: "Identity commitment to remove",
    },
    { name: "from", type: "keyword" },
    { name: "group", type: "number", description: "Group id" },
  ],
  async run(module, { commitment, group }, { report }) {
    const { address } = await requireSemaphore(module);
    const groupId = parseGroupId(group);
    const target = parseFieldInput(commitment, "commitment");
    const h = await loadPoseidon2();
    const members = await getGroupMembers(module, groupId, h, report);
    const index = members.indexOf(target);
    if (index === -1) {
      throw new ErrorException(
        `semaphore: commitment ${target} is not a member of group ${groupId}`,
      );
    }
    const { siblings } = leanProof(members, index, h);
    return report
      .task(phrase("Remove a member from group $group", { group: groupId }))
      .send(
        "remove the member",
        encodeAction(address, "removeMember(uint256,uint256,uint256[])", [
          Num.fromBigInt(groupId),
          Num.fromBigInt(target),
          siblings.map(Num.fromBigInt),
        ]),
        { noun: "removal" },
      );
  },
});
