import {
  defineCommand,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import {
  getSmartCompileContext,
  smartSignatureCall,
} from "@evmcrispr/sdk/onchain";
import { isAddress, isHex } from "viem";
import type AccessControl from "..";
import { hashOperationLocal, scheduleReader } from "../follow";

export default defineCommand({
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
      explicitZero: true,
      type: "number",
      runtime: true,
      description:
        "Unix timestamp at which the operation becomes executable (default 0 = as soon as the delay allows)",
    },
  ],
  async run(
    module: AccessControl,
    { manager: managerArg, target: targetArg, signature, params },
    { opts, report },
  ) {
    const manager = unwrap(managerArg);
    const target = unwrap(targetArg);

    const data = smartSignatureCall(module, signature, params ?? []);
    const action = encodeAction(manager, "schedule(address,bytes,uint48)", [
      target,
      data,
      opts.when ?? Num.fromBigInt(0n),
    ]);
    const fn = String(signature).split("(")[0];
    const task = report
      .task(phrase("Schedule $fn on $target", { fn, target }))
      .send("schedule", action, { noun: "scheduling" });
    // A smart batch may take any of these from the chain.
    if (
      getSmartCompileContext(module) ||
      typeof manager !== "string" ||
      !isAddress(manager) ||
      typeof target !== "string" ||
      !isAddress(target) ||
      !isHex(data)
    )
      return task;
    const id = hashOperationLocal(await module.getSender(), target, data);
    return task.wait(1, {
      read: (_receipt, client) => scheduleReader(client, manager, id),
      unread: "Scheduled. The manager does not say until when",
    });
  },
});
