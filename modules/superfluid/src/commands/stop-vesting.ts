import {
  defineCommand,
  encodeAction,
  phrase,
  tokenSymbol,
  unwrap,
} from "@evmcrispr/sdk";
import type Superfluid from "..";
import { VESTING_SCHEDULER_V3 } from "../addresses";
import { requireCore, requirePeripheral } from "../utils/protocol";
import { resolveSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "stop-vesting",
  description:
    "Delete a pending vesting schedule, or end a running one immediately with --now true (the receiver keeps what has vested so far).",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
    { name: "to", type: "keyword" },
    {
      name: "receiver",
      runtime: true,
      type: "address",
      description: "Vesting receiver",
    },
  ],
  opts: [
    {
      name: "now",
      type: "bool",
      description:
        "End a running schedule immediately instead of deleting a pending one",
    },
  ],
  async run(
    module: Superfluid,
    { token: tokenArg, receiver: receiverArg },
    { opts, report },
  ) {
    const token = String(tokenArg);
    const receiver = unwrap(receiverArg);

    const chainId = await requireCore(module);
    const scheduler = requirePeripheral(
      VESTING_SCHEDULER_V3,
      chainId,
      "VestingScheduler",
    );
    const superToken = await resolveSuperToken(module, token);
    const endNow = opts.now === true;
    const fn = endNow
      ? "endVestingScheduleNow(address,address)"
      : "deleteVestingSchedule(address,address)";
    return report
      .task(
        phrase("Stop the vesting of $superToken to $account", {
          superToken: tokenSymbol(superToken),
          account: receiver,
        }),
      )
      .send(
        "stop the vesting",
        encodeAction(scheduler, fn, [superToken, receiver]),
        { noun: "change" },
      );
  },
});
