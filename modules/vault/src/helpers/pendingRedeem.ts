import { connectedAccount, defineReadHelper } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { erc7540Abi } from "../erc7540";

export default defineReadHelper<Vault>({
  name: "pendingRedeem",
  batchable: false,
  description:
    "Shares of a pending (not yet fulfilled) redemption request on an ERC-7540 vault, in base units of the share.",
  returnType: "number",
  args: [
    {
      name: "vault",
      type: "address",
      description: "ERC-7540 vault address",
    },
    {
      name: "controller",
      type: "address",
      optional: true,
      description:
        "Controller of the request (defaults to the connected account)",
    },
    {
      name: "requestId",
      type: "number",
      optional: true,
      description:
        "Request id (defaults to 0, the controller-keyed convention)",
    },
  ],
  read: {
    abi: erc7540Abi,
    function: "pendingRedeemRequest",
    on: "vault",
    expects: "an ERC-7540 vault",
    args: ["requestId", "controller"],
    defaults: { requestId: 0n, controller: connectedAccount },
  },
});
