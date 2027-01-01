import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  encodeAction,
  Num,
  phrase,
  tokenSymbol,
  unwrap,
} from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { cfaForwarder } from "../addresses";
import { requireCore } from "../utils/protocol";
import { resolveSmartSuperToken } from "../utils/supertoken";

export default defineCommand({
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
    { name: "to", type: "keyword" },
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
  async run(
    module: Superfluid,
    { token: tokenArg, receiver: receiverArg },
    { opts, report },
  ) {
    const fromValue = unwrap(opts.from);
    const token = isRuntimeValue(tokenArg) ? tokenArg : String(tokenArg);
    const receiver = unwrap(receiverArg);

    const chainId = await requireCore(module);
    const forwarder = cfaForwarder(chainId);
    const superToken = await resolveSmartSuperToken(module, token);
    const send = (actions: Action | Action[]) =>
      report
        .task(
          phrase("Stop the stream of $superToken to $account", {
            superToken: tokenSymbol(superToken),
            account: receiver,
          }),
        )
        .send("stop the stream", actions, { noun: "change" });

    if (fromValue === undefined) {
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
        fromValue,
        receiver,
        "0x",
      ]),
    );
  },
});
