import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Governor from "..";
import { governorAbi } from "../utils";

const PROPOSAL_STATES = [
  "Pending",
  "Active",
  "Canceled",
  "Defeated",
  "Succeeded",
  "Queued",
  "Expired",
  "Executed",
] as const;

export default defineReadHelper<Governor>({
  name: "proposalState",
  batchable: false,
  description:
    "Current state of a Governor proposal: Pending, Active, Canceled, Defeated, Succeeded, Queued, Expired or Executed.",
  compileDescription:
    "Returns the raw uint8 enum (0 Pending, 1 Active, 2 Canceled, 3 Defeated, 4 Succeeded, 5 Queued, 6 Expired, 7 Executed), not the name.",
  facesDiffer: "off-chain it is the name of the state, and on-chain its number",
  returnType: "string",
  args: [
    { name: "governor", type: "address", description: "Governor address" },
    { name: "proposalId", type: "number", description: "Proposal id" },
  ],
  read: {
    abi: governorAbi,
    function: "state",
    on: "governor",
    args: ["proposalId"],
    show: (state: number) => PROPOSAL_STATES[state] ?? String(state),
  },
});
