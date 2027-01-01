import { bytes, defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Governor from "..";
import { operationReader } from "../follow";
import {
  callCount,
  collectBlockActions,
  hashOperationBatchLocal,
} from "../utils";

const ZERO_BYTES32 = `0x${"00".repeat(32)}` as const;

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command opens a separate atomic execution context; nested atomic blocks are unsupported.",
  },
  name: "timelock-schedule",
  description:
    "Schedule a batch of actions on a TimelockController. Optionally binds the operation id to a variable for later state checks or cancellation.",
  createsBatchContext: true,
  args: [
    {
      name: "variable",
      type: "variable",
      optional: true,
      description: "Variable to bind the operation id to",
    },
    {
      name: "timelock",
      type: "address",
      description: "TimelockController address",
    },
    {
      name: "delay",
      type: "number",
      explicitZero: true,
      description:
        "Delay, in time units (e.g. 2d; at least the timelock minimum delay)",
    },
    {
      name: "actions",
      type: "block",
      description: "Block of commands making up the operation",
    },
  ],
  opts: [
    {
      name: "predecessor",
      type: "bytes32",
      description: "Operation id that must execute first (default none)",
    },
    {
      name: "salt",
      type: "bytes32",
      description: "Salt to disambiguate identical operations (default zero)",
    },
  ],
  async run(
    module: Governor,
    { variable, timelock: { value: timelock }, delay, actions },
    { opts, interpreters, report },
  ) {
    const { inner, targets, values, calldatas } = await collectBlockActions(
      "timelock-schedule",
      actions,
      interpreters,
      {
        module,
        sender: timelock,
      },
    );
    const predecessor = opts.predecessor?.value ?? ZERO_BYTES32;
    const salt = opts.salt?.value ?? ZERO_BYTES32;

    const operationId = hashOperationBatchLocal(
      targets,
      values.map((v) => v.toBigInt()),
      calldatas,
      predecessor,
      salt,
    );
    if (variable) {
      module.setVariable(variable, bytes(operationId));
    }

    return report
      .task(
        phrase("Schedule $calls on timelock $timelock", {
          calls: callCount(targets),
          timelock,
        }),
      )
      .send(
        "schedule",
        encodeAction(
          timelock,
          "scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)",
          [targets, values, calldatas, predecessor, salt, delay],
        ),
        { noun: "scheduling" },
      )
      .wait(1, {
        read: (_receipt, client) =>
          operationReader(client, timelock, operationId),
        unread: "Scheduled. The timelock does not say until when",
      })
      .carry(inner, "Scheduled, not executed");
  },
});
