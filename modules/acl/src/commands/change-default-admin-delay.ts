import {
  defineCommand,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { getSmartCompileContext, isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { isAddress } from "viem";
import type AccessControl from "..";
import { delayChangeReader } from "../follow";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "change-default-admin-delay",
  description:
    "Schedule a change of the delay applied to future default admin transfers.",
  args: [
    {
      name: "contract",
      type: "address",
      runtime: true,
      description: "AccessControlDefaultAdminRules contract address",
    },
    {
      name: "delay",
      type: "number",
      explicitZero: true,
      runtime: true,
      description: "New delay, in time units (e.g. 5d)",
    },
  ],
  async run(
    module: AccessControl,
    { contract: contractArg, delay },
    { report },
  ) {
    const contract = unwrap(contractArg);

    const action = encodeAction(contract, "changeDefaultAdminDelay(uint48)", [
      delay,
    ]);
    const task = report
      .task(
        phrase("Change the admin transfer delay of $contract", { contract }),
      )
      .send("change the delay", action, { noun: "change" });
    // A smart batch may take them from the chain.
    if (
      getSmartCompileContext(module) ||
      typeof contract !== "string" ||
      !isAddress(contract) ||
      isRuntimeValue(delay)
    )
      return task;
    const wanted = Num(delay).toBigInt();
    return task.wait(1, {
      read: (_receipt, client) => delayChangeReader(client, contract, wanted),
      unread: "Scheduled. The contract does not say from when it applies",
    });
  },
});
