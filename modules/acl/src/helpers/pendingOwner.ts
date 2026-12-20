import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { ownableAbi } from "../utils";

export default defineReadHelper<AccessControl>({
  name: "pendingOwner",
  batchable: false,
  description:
    "Pending owner of an Ownable2Step contract (the zero address when no transfer is in progress).",
  returnType: "address",
  args: [
    {
      name: "contract",
      type: "address",
      description: "Ownable2Step contract address",
    },
  ],
  read: {
    abi: ownableAbi,
    function: "pendingOwner",
    on: "contract",
  },
});
