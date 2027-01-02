import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import { smartSignatureCall } from "@evmcrispr/sdk/onchain";
import type AccessControl from "..";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "cancel-scheduled",
  description:
    "Cancel a scheduled AccessManager operation. Callable by its scheduler, a guardian of the required role, or an admin.",
  args: [
    {
      name: "manager",
      type: "address",
      runtime: true,
      description: "AccessManager address",
    },
    {
      name: "caller",
      type: "address",
      runtime: true,
      description: "Account that scheduled the operation",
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
      description: "Function of the scheduled call",
    },
    {
      name: "params",
      type: "any",
      runtime: true,
      description: "Arguments matching the signature types",
      rest: true,
    },
  ],
  async run(
    module: AccessControl,
    {
      manager: managerArg,
      caller: callerArg,
      target: targetArg,
      signature,
      params,
    },
    { report },
  ) {
    const manager = unwrap(managerArg);
    const caller = unwrap(callerArg);
    const target = unwrap(targetArg);

    return report
      .task(
        phrase("Cancel the scheduled call to $contract", { contract: target }),
      )
      .send(
        "cancel the call",
        encodeAction(manager, "cancel(address,address,bytes)", [
          caller,
          target,
          smartSignatureCall(module, signature, params ?? []),
        ]),
        { noun: "cancellation" },
      );
  },
});
