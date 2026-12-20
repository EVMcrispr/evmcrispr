import { defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { superTokenAbi } from "../abis";
import { superTokenAddress } from "../utils/onchain";

export default defineReadHelper<Superfluid>({
  name: "underlying",
  batchable: false,
  description:
    "Underlying ERC-20 of a SuperToken (the zero address for native-asset SuperTokens like ETHx or xDAIx).",
  returnType: "address",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol or address",
    },
  ],
  read: {
    abi: superTokenAbi,
    function: "getUnderlyingToken",
    on: "token",
    expects: "a SuperToken",
    resolve: { token: superTokenAddress },
  },
});
