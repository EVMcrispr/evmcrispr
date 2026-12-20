import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Semaphore from "..";
import { requireSemaphore, SEMAPHORE_ABI } from "../utils/semaphore";

export default defineReadHelper<Semaphore>({
  name: "depth",
  description: "The current depth of a Semaphore group's member tree.",
  returnType: "number",
  batchable: false,
  args: [{ name: "group", type: "number", description: "Group id" }],
  read: {
    abi: SEMAPHORE_ABI,
    function: "getMerkleTreeDepth",
    on: async (module) => (await requireSemaphore(module)).address,
    args: ["group"],
  },
});
