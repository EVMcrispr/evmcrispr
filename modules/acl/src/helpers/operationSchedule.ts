import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { accessManagerAbi } from "../utils";

export default defineReadHelper<AccessControl>({
  name: "operationSchedule",
  batchable: false,
  description:
    "Timestamp at which a scheduled AccessManager operation becomes executable (0 when unset, expired or already executed).",
  returnType: "number",
  args: [
    { name: "manager", type: "address", description: "AccessManager address" },
    {
      name: "operationId",
      type: "bytes32",
      description: "Operation id from @acl:operationId",
    },
  ],
  read: {
    abi: accessManagerAbi,
    function: "getSchedule",
    on: "manager",
    args: ["operationId"],
  },
});
