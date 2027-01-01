import { encodeSignatureCall } from "@evmcrispr/sdk";
import { defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";
import { accessManagerAbi } from "../utils";

export default defineValueHelper<AccessControl>({
  name: "operationId",
  batchable: false,
  description:
    "Operation id of an AccessManager call (hashOperation of caller, target and calldata), for use with @acl:operationSchedule.",
  returnType: "bytes32",
  args: [
    { name: "manager", type: "address", description: "AccessManager address" },
    {
      name: "caller",
      type: "address",
      description: "Account that schedules the operation",
    },
    {
      name: "target",
      type: "address",
      description: "Managed contract address",
    },
    {
      name: "signature",
      type: "string",
      description: "Function signature (e.g. mint(address,uint256))",
    },
    {
      name: "params",
      type: "array",
      description: "Arguments matching the signature types",
      optional: true,
    },
  ],
  fixed: ["signature", "params"],
  value: ({ manager, caller, target, signature, params = [] }) =>
    read(manager, accessManagerAbi, "hashOperation", [
      caller,
      target,
      encodeSignatureCall(signature, params),
    ]),
});
