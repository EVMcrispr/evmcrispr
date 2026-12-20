import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { superfluidPoolAbi } from "../abis";

export default defineReadHelper<Superfluid>({
  name: "claimable",
  batchable: false,
  description:
    "Amount a member can claim from a GDA pool right now (accrued earnings not yet reflected in their balance).",
  returnType: "number",
  args: [
    { name: "pool", type: "address", description: "GDA pool address" },
    { name: "member", type: "address", description: "Pool member" },
  ],
  read: {
    abi: superfluidPoolAbi,
    function: "getClaimableNow",
    on: "pool",
    args: ["member"],
    // (claimableBalance, timestamp)
    word: 0,
  },
});
