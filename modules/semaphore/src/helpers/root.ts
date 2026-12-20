import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Semaphore from "..";
import { requireSemaphore, SEMAPHORE_ABI } from "../utils/semaphore";

export default defineReadHelper<Semaphore>({
  name: "root",
  description: "The current Merkle root of a Semaphore group's member tree.",
  returnType: "number",
  batchable: false,
  args: [{ name: "group", type: "number", description: "Group id" }],
  read: {
    abi: SEMAPHORE_ABI,
    function: "getMerkleTreeRoot",
    on: async (module) => (await requireSemaphore(module)).address,
    args: ["group"],
  },
});
