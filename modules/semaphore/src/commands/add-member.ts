import { parseFieldInput } from "@evmcrispr/module-circom";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  words,
} from "@evmcrispr/sdk";
import {
  amountParam,
  isRuntimeValue,
  smartValueElement,
} from "@evmcrispr/sdk/onchain";
import type Semaphore from "..";
import { parseGroupId, requireSemaphore } from "../utils/semaphore";

export default defineCommand<Semaphore>({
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
    { name: "to", type: "command", description: "Keyword `to`" },
    { name: "group", type: "number", runtime: true, description: "Group id" },
  ],
  completions: { to: () => [fieldItem("to")] },
  async run(module, { commitment, to, group }, { report }) {
    if (to !== "to") {
      throw new ErrorException(`expected keyword "to", got "${to}"`);
    }
    const { address } = await requireSemaphore(module);
    const groupId = isRuntimeValue(group) ? group : parseGroupId(group);
    if (isRuntimeValue(commitment) && /\[\]$/.test(commitment.abiType.type)) {
      return report
        .task(
          words`Add ${Array.isArray(commitment) ? `${commitment.length} members` : "a member"} to group ${groupId}`,
        )
        .send(
          "add to the group",
          encodeAction(address, "addMembers(uint256,uint256[])", [
            amountParam(groupId),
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
          words`Add ${Array.isArray(commitment) ? `${commitment.length} members` : "a member"} to group ${groupId}`,
        )
        .send(
          "add to the group",
          encodeAction(address, "addMembers(uint256,uint256[])", [
            amountParam(groupId),
            commitments.map(amountParam),
          ]),
          { noun: "addition" },
        );
    }
    return report
      .task(
        words`Add ${Array.isArray(commitment) ? `${commitment.length} members` : "a member"} to group ${groupId}`,
      )
      .send(
        "add to the group",
        encodeAction(address, "addMember(uint256,uint256)", [
          amountParam(groupId),
          isRuntimeValue(commitment)
            ? commitment
            : amountParam(parseFieldInput(commitment, "commitment")),
        ]),
        { noun: "addition" },
      );
  },
});
