import { parseFieldInput } from "@evmcrispr/module-circom";
import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import { isRuntimeValue, smartValueElement } from "@evmcrispr/sdk/onchain";
import type Semaphore from "..";
import { parseGroupId, requireSemaphore } from "../utils/semaphore";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "add-member",
  description:
    "Add an identity commitment (or an array of them) to a Semaphore group. Only the group admin can execute the resulting transaction.",
  args: [
    {
      name: "commitment",
      type: "any",
      runtime: true,
      description: "Identity commitment, or an array of commitments",
    },
    { name: "to", type: "keyword" },
    { name: "group", type: "number", runtime: true, description: "Group id" },
  ],
  async run(module: Semaphore, { commitment, group }, { report }) {
    const { address } = await requireSemaphore(module);
    const groupId = isRuntimeValue(group) ? group : parseGroupId(group);
    if (isRuntimeValue(commitment) && /\[\]$/.test(commitment.abiType.type)) {
      return report
        .task(
          phrase("Add $members to group $group", {
            members: Array.isArray(commitment)
              ? `${commitment.length} members`
              : "a member",
            group: groupId,
          }),
        )
        .send(
          "add to the group",
          encodeAction(address, "addMembers(uint256,uint256[])", [
            groupId,
            commitment,
          ]),
          { noun: "addition" },
        );
    }
    if (isRuntimeValue(commitment)) {
      const length = commitment.abiType.type.match(/^uint256\[(\d+)\]$/)?.[1];
      if (length && Number(length) <= 10_000) {
        const source = commitment;
        commitment = Array.from({ length: Number(length) }, (_, i) =>
          smartValueElement(module, source, i),
        );
      }
    }
    if (Array.isArray(commitment)) {
      const commitments = commitment.map((c, i) =>
        isRuntimeValue(c) ? c : parseFieldInput(c, `commitment[${i}]`),
      );
      return report
        .task(
          phrase("Add $members to group $group", {
            members: Array.isArray(commitment)
              ? `${commitment.length} members`
              : "a member",
            group: groupId,
          }),
        )
        .send(
          "add to the group",
          encodeAction(address, "addMembers(uint256,uint256[])", [
            groupId,
            commitments,
          ]),
          { noun: "addition" },
        );
    }
    return report
      .task(
        phrase("Add $members to group $group", {
          members: Array.isArray(commitment)
            ? `${commitment.length} members`
            : "a member",
          group: groupId,
        }),
      )
      .send(
        "add to the group",
        encodeAction(address, "addMember(uint256,uint256)", [
          groupId,
          isRuntimeValue(commitment)
            ? commitment
            : parseFieldInput(commitment, "commitment"),
        ]),
        { noun: "addition" },
      );
  },
});
