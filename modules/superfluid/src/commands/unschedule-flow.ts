import {
  defineCommand,
  encodeAction,
  phrase,
  tokenSymbol,
} from "@evmcrispr/sdk";
import type Superfluid from "..";
import { FLOW_SCHEDULER } from "../addresses";
import { requireCore, requirePeripheral } from "../utils/protocol";
import { resolveSmartSuperToken } from "../utils/supertoken";

export default defineCommand<Superfluid>({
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
  async run(module, { token, receiver }, { report }) {
    const chainId = await requireCore(module);
    const scheduler = requirePeripheral(
      FLOW_SCHEDULER,
      chainId,
      "FlowScheduler",
    );
    const superToken = await resolveSmartSuperToken(module, token);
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
