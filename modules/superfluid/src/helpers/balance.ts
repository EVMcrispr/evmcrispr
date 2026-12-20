import { connectedAccount, defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { superTokenAbi } from "../abis";
import { superTokenAddress } from "../utils/onchain";

export default defineReadHelper<Superfluid>({
  name: "balance",
  batchable: false,
  description:
    "Real-time available SuperToken balance of an account: the streaming balance at this instant, minus buffer deposits. Negative when the account is critical.",
  returnType: "number",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol or address",
    },
    {
      name: "account",
      type: "address",
      optional: true,
      description: "Account to inspect (defaults to the connected account)",
    },
  ],
  read: {
    abi: superTokenAbi,
    function: "realtimeBalanceOfNow",
    on: "token",
    args: ["account"],
    defaults: { account: connectedAccount },
    resolve: { token: superTokenAddress },
    // The available balance, already net of the buffer.
    word: 0,
  },
});
