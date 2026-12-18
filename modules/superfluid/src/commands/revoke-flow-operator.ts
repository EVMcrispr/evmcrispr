import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  words,
} from "@evmcrispr/sdk";
import type Superfluid from "..";
import { cfaForwarder } from "../addresses";
import { requireCore } from "../utils/protocol";
import { resolveSuperToken } from "../utils/supertoken";

export default defineCommand<Superfluid>({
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
    { name: "from", type: "command", description: "Keyword `from`" },
    {
      name: "operator",
      runtime: true,
      type: "address",
      description: "Flow operator",
    },
  ],
  completions: { from: () => [fieldItem("from")] },
  async run(module, { token, from, operator }, { report }) {
    if (from !== "from") {
      throw new ErrorException(`expected keyword "from", got "${from}"`);
    }
    const chainId = await requireCore(module);
    const superToken = await resolveSuperToken(module, token);
    return report
      .task(
        words`Stop ${words.or(operator, "an operator")} from managing your streams of ${words.token(superToken)}`,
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
