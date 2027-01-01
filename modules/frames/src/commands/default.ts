import type { BlockExpressionNode, TransactionAction } from "@evmcrispr/sdk";
import {
  type Action,
  defineCommand,
  ErrorException,
  isBatchedAction,
  isSmartBatchAction,
  passOn,
} from "@evmcrispr/sdk";
import type Frames from "..";
import { defaultCalls } from "../marks";

export default defineCommand<Frames>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "A frame transaction is its own transaction; it cannot run inside a smart batch.",
  },
  name: "default",
  description:
    "Run the block’s calls from the entry point as DEFAULT frames inside `frames:tx`.",
  args: [
    {
      name: "block",
      type: "block",
      description: "Commands whose calls become DEFAULT frames",
    },
  ],
  async run(module, { block }, { interpreters }) {
    if (module.depth === 0)
      throw new ErrorException("default only works inside frames:tx");
    const actions =
      ((await interpreters.interpretNode(block as BlockExpressionNode, {
        batchContext: interpreters.batchContext,
      })) as Action[] | undefined) ?? [];
    if (actions.some(isSmartBatchAction))
      throw Error(
        "A smart batch requires SENDER frames and cannot run inside default",
      );
    for (const action of actions) {
      if (isBatchedAction(action))
        for (const call of action.actions) defaultCalls.add(call);
      else if (!("type" in action) || action.type === undefined)
        defaultCalls.add(action as TransactionAction);
    }
    return passOn(actions);
  },
});
