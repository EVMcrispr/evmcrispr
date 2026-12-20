import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { ownableAbi } from "../utils";

export default defineReadHelper<AccessControl>({
  name: "owner",
  batchable: false,
  description: "Current owner of an Ownable contract.",
  returnType: "address",
  args: [
    {
      name: "contract",
      type: "address",
      description: "Ownable contract address",
    },
  ],
  read: {
    abi: ownableAbi,
    function: "owner",
    on: "contract",
  },
});
