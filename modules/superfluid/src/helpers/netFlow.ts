import { add, defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { cfaForwarderAbi, gdaForwarderAbi } from "../abis";
import { cfaForwarder, GDA_FORWARDER } from "../addresses";
import { superTokenAddress } from "../utils/onchain";
import { requireCore } from "../utils/protocol";

export default defineValueHelper<Superfluid>({
  name: "netFlow",
  batchable: false,
  description:
    "Net flow rate of an account (all incoming minus all outgoing streams, CFA plus GDA), in wei per second. Negative means the balance is draining.",
  returnType: "number",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol or address",
    },
    { name: "account", type: "address", description: "Account to inspect" },
  ],
  resolve: { token: superTokenAddress },
  // The CFA and the GDA forwarder each know only their own half.
  value: async ({ token, account }, module) =>
    add(
      read(
        cfaForwarder(await requireCore(module)),
        cfaForwarderAbi,
        "getAccountFlowrate",
        [token, account],
      ),
      read(GDA_FORWARDER, gdaForwarderAbi, "getNetFlow", [token, account]),
    ),
});
