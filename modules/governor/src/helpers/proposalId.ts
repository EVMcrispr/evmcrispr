import { ErrorException, isHexString, Num } from "@evmcrispr/sdk";
import {
  defineValueHelper,
  orElse,
  plainOnly,
  read,
} from "@evmcrispr/sdk/onchain";
import { isAddress, isHex } from "viem";
import type Governor from "..";
import { governorAbi, hashDescription, hashProposalLocal } from "../utils";

export default defineValueHelper<Governor>({
  name: "proposalId",
  batchable: false,
  description:
    "Proposal id of a Governor proposal, derived from its targets, values, calldatas and description. Prefer the optional variable of governor:propose when creating the proposal in the same script.",
  compileDescription:
    "Tries `getProposalId` and falls back to `hashProposal`, whichever derivation the governor exposes.",
  returnType: "number",
  args: [
    { name: "governor", type: "address", description: "Governor address" },
    { name: "targets", type: "array", description: "Target addresses" },
    { name: "values", type: "array", description: "ETH values in wei" },
    { name: "calldatas", type: "array", description: "Encoded calldata bytes" },
    {
      name: "description",
      type: "string",
      description: "Proposal description",
    },
  ],
  fixed: ["targets", "values", "calldatas", "description"],
  value: ({ governor, targets, values, calldatas, description }) => {
    const proposal = [
      (targets as unknown[]).map((t) => {
        if (typeof t !== "string" || !isAddress(t))
          throw new ErrorException(
            `<targets> must contain addresses, got ${t}`,
          );
        return t;
      }),
      (values as unknown[]).map((v) =>
        (v instanceof Num ? v : Num(String(v))).toBigInt(),
      ),
      (calldatas as unknown[]).map((c) => {
        if (!isHexString(c) || !isHex(String(c)) || String(c).length % 2)
          throw new ErrorException(
            `<calldatas> must contain hex bytes, got ${c}`,
          );
        return String(c) as `0x${string}`;
      }),
      hashDescription(description),
    ] as const;
    // Modern governors have getProposalId, older ones only hashProposal.
    return orElse(
      read(governor, governorAbi, "getProposalId", proposal),
      orElse(
        read(governor, governorAbi, "hashProposal", proposal),
        plainOnly([], () => hashProposalLocal(...proposal)),
      ),
    );
  },
});
