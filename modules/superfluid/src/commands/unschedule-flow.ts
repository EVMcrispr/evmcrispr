import {
  defineCommand,
  encodeAction,
  phrase,
  tokenSymbol,
  unwrap,
} from "@evmcrispr/sdk";
import { isRuntimeValue, releaseAllowance } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { FLOW_SCHEDULER } from "../addresses";
import { requireCore, requirePeripheral } from "../utils/protocol";
import { resolveSmartSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "unschedule-flow",
  description:
    "Cancel a pending flow schedule (both its start and end legs). Streams already opened keep running — use stop-stream for those.",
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
      runtime: true,
      type: "address",
      description: "Scheduled receiver",
    },
  ],
  async run(
    module: Superfluid,
    { token: tokenArg, receiver: receiverArg },
    { report },
  ) {
    const token = isRuntimeValue(tokenArg) ? tokenArg : String(tokenArg);
    const receiver = unwrap(receiverArg);

    const chainId = await requireCore(module);
    const scheduler = requirePeripheral(
      FLOW_SCHEDULER,
      chainId,
      "FlowScheduler",
    );
    const superToken = await resolveSmartSuperToken(module, token);
    if (!isRuntimeValue(superToken) && !isRuntimeValue(receiver))
      await releaseAllowance(
        module,
        {
          token: superToken,
          owner: await module.getSender(),
          spender: scheduler,
        },
        receiver,
      );
    return report
      .task(
        phrase("Delete the scheduled stream of $superToken to $account", {
          superToken: tokenSymbol(superToken),
          account: receiver,
        }),
      )
      .send(
        "delete the schedule",
        encodeAction(scheduler, "deleteFlowSchedule(address,address,bytes)", [
          superToken,
          receiver,
          "0x",
        ]),
        { noun: "deletion" },
      );
  },
});
