import { ErrorException, normalizeSignature } from "@evmcrispr/sdk";
import { defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import { toFunctionSelector } from "viem";
import type AccessControl from "..";
import { accessManagerAbi } from "../utils";

export default defineValueHelper<AccessControl>({
  name: "canCall",
  batchable: false,
  description:
    "Whether a caller can immediately call a restricted function of a contract managed by an AccessManager.",
  compileDescription: "Reads the immediate flag of the pair, not the delay.",
  returnType: "bool",
  args: [
    { name: "manager", type: "address", description: "AccessManager address" },
    { name: "caller", type: "address", description: "Calling account" },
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
  ],
  fixed: ["signature"],
  value: ({ manager, caller, target, signature }) => {
    let selector: `0x${string}`;
    try {
      selector = toFunctionSelector(normalizeSignature(signature));
    } catch {
      throw new ErrorException(`invalid function signature: ${signature}`);
    }
    return read(
      manager,
      accessManagerAbi,
      "canCall",
      [caller, target, selector],
      { word: "immediate" },
    );
  },
});
