import {
  defineCommand,
  encodeAction,
  phrase,
  tokenSymbol,
  unwrap,
} from "@evmcrispr/sdk";
import type Superfluid from "..";
import { cfaForwarder } from "../addresses";
import { requireCore } from "../utils/protocol";
import { resolveSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "revoke-flow-operator",
  description:
    "Revoke an operator's permissions over your streams of a SuperToken.",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
    { name: "from", type: "keyword" },
    {
      name: "operator",
      runtime: true,
      type: "address",
      description: "Flow operator",
    },
  ],
  async run(
    module: Superfluid,
    { token: tokenArg, operator: operatorArg },
    { report },
  ) {
    const token = String(tokenArg);
    const operator = unwrap(operatorArg);

    const chainId = await requireCore(module);
    const superToken = await resolveSuperToken(module, token);
    return report
      .task(
        phrase("Stop $operator from managing your streams of $superToken", {
          operator,
          superToken: tokenSymbol(superToken),
        }),
      )
      .send(
        "revoke the permissions",
        encodeAction(
          cfaForwarder(chainId),
          "revokePermissions(address,address)",
          [superToken, operator],
        ),
        { noun: "revocation" },
      );
  },
});
