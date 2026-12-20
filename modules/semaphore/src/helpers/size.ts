import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Semaphore from "..";
import { requireSemaphore, SEMAPHORE_ABI } from "../utils/semaphore";

export default defineReadHelper<Semaphore>({
  name: "size",
  description:
    "The number of leaves in a Semaphore group's member tree (removed members keep their slot as 0).",
  returnType: "number",
  batchable: false,
  args: [{ name: "group", type: "number", description: "Group id" }],
  read: {
    abi: SEMAPHORE_ABI,
    function: "getMerkleTreeSize",
    on: async (module) => (await requireSemaphore(module)).address,
    args: ["group"],
  },
});
