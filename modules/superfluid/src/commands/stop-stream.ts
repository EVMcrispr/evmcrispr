import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  Num,
  words,
} from "@evmcrispr/sdk";
import type Superfluid from "..";
import { cfaForwarder } from "../addresses";
import { requireCore } from "../utils/protocol";
import { resolveSmartSuperToken } from "../utils/supertoken";

export default defineCommand<Superfluid>({
  smartSupport: { kind: "runtime" },
  name: "stop-stream",
  description:
    "Stop a money stream to a receiver, refunding the sender's buffer deposit. With --from, deletes another sender's stream — allowed for the stream's receiver, a granted flow operator, or anyone once the sender is insolvent.",
  args: [
    {
      name: "token",
      runtime: true,
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
    { name: "to", type: "command", description: "Keyword `to`" },
    {
      name: "receiver",
      type: "address",
      runtime: true,
      description: "Stream receiver",
    },
  ],
  opts: [
    {
      name: "from",
      type: "address",
      runtime: true,
      description:
        "Stream sender when stopping a stream you don't send (as receiver or flow operator)",
    },
  ],
  completions: { to: () => [fieldItem("to")] },
  async run(module, { token, to, receiver }, { opts, report }) {
    if (to !== "to") {
      throw new ErrorException(`expected keyword "to", got "${to}"`);
    }
    const chainId = await requireCore(module);
    const forwarder = cfaForwarder(chainId);
    const superToken = await resolveSmartSuperToken(module, token);
    const send = (actions: Action | Action[]) =>
      report
        .task(
          words`Stop the stream of ${words.token(superToken)} to ${words.or(receiver, "an account")}`,
        )
        .send("stop the stream", actions, { noun: "change" });

    if (opts.from === undefined) {
      return send(
        encodeAction(forwarder, "setFlowrate(address,address,int96)", [
          superToken,
          receiver,
          Num.fromBigInt(0n),
        ]),
      );
    }

    return send(
      encodeAction(forwarder, "deleteFlow(address,address,address,bytes)", [
        superToken,
        opts.from,
        receiver,
        "0x",
      ]),
    );
  },
});
