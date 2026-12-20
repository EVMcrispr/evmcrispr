import { defineCommand, encodeAction, Num, words } from "@evmcrispr/sdk";
import {
  getSmartCompileContext,
  smartSignatureCall,
} from "@evmcrispr/sdk/onchain";
import { isAddress, isHex } from "viem";
import type AccessControl from "..";
import { hashOperationLocal, scheduleReader } from "../follow";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "schedule",
  description:
    "Schedule a delayed operation on an AccessManager for later execution with acl:execute-scheduled.",
  args: [
    {
      name: "manager",
      type: "address",
      runtime: true,
      description: "AccessManager address",
    },
    {
      name: "target",
      type: "address",
      runtime: true,
      description: "Managed contract address",
    },
    {
      name: "signature",
      type: "write-abi",
      description: "Function to call on the target",
    },
    {
      name: "params",
      type: "any",
      runtime: true,
      description: "Arguments matching the signature types",
      rest: true,
    },
  ],
  opts: [
    {
      name: "when",
      type: "number",
      runtime: true,
      description:
        "Unix timestamp at which the operation becomes executable (default 0 = as soon as the delay allows)",
    },
  ],
  async run(module, { manager, target, signature, params }, { opts, report }) {
    const data = smartSignatureCall(module, signature, params ?? []);
    const action = encodeAction(manager, "schedule(address,bytes,uint48)", [
      target,
      data,
      opts.when ?? Num.fromBigInt(0n),
    ]);
    const fn = String(signature).split("(")[0];
    // A smart batch may take any of these from the chain.
    if (
      getSmartCompileContext(module) ||
      !isAddress(manager) ||
      !isAddress(target) ||
      !isHex(data)
    )
      return report
        .task(words`Schedule ${fn}`)
        .send("schedule", action, { noun: "scheduling" });
    const id = hashOperationLocal(await module.getSender(), target, data);
    return report
      .task(words`Schedule ${fn} on ${target}`)
      .send("schedule", action, { noun: "scheduling" })
      .wait(1, {
        read: (_receipt, client) => scheduleReader(client, manager, id),
        unread: "Scheduled. The manager does not say until when",
      });
  },
});
