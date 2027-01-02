import type { BindingsManager } from "../BindingsManager";
import { ErrorException } from "../errors";
import type { DestructureSlot } from "../types";
import { BindingsSpace } from "../types";
import { captureProjection, type Data } from "./value";

/** Capture slots omit the $ prefix. Validate the whole pattern first. */
export function applyDestructure(
  slots: DestructureSlot[],
  args: readonly Data[],
  contextName: string,
  bindingsManager: BindingsManager,
  assign = (assignments: [string, Data][]) =>
    bindingsManager.assignManyAt(
      bindingsManager.callDepth ?? 0,
      assignments,
      BindingsSpace.USER,
    ),
): void {
  const pending: [string, Data][] = [];
  function collect(pattern: DestructureSlot[], items: readonly Data[]) {
    pattern.forEach((slot, i) => {
      if (slot === null) return;
      if (slot === "...")
        throw new ErrorException(
          `the ... rest marker is not supported in "${contextName}" captures — use holes (_) instead`,
        );
      if (i >= items.length)
        throw new ErrorException(
          `destructure index ${i} out of bounds for "${contextName}" (${items.length} args)`,
        );
      const value = items[i];
      if (typeof slot !== "string") {
        collect(slot, Array.isArray(value) ? value : [value]);
        return;
      }
      pending.push([`$${slot}`, captureProjection(value)]);
    });
  }
  collect(slots, args);
  assign(pending);
}
