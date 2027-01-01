import type { Action } from "@evmcrispr/sdk";
import type { SmartBatchAction } from "@evmcrispr/sdk/host";

/** The plan of an action that sends a smart block: a smart batch, or what a
 *  command makes of one (`safe:execute !( ... )`). */
export const planOf = (action: Action): SmartBatchAction["plan"] | undefined =>
  "executionPlan" in action && action.executionPlan
    ? action.executionPlan
    : (action as Partial<SmartBatchAction>).type === "smartBatch"
      ? (action as unknown as SmartBatchAction).plan
      : undefined;
