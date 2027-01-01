import type { BindingsManager } from "../BindingsManager";
import { ErrorException } from "../errors";
import type { DestructureSlot } from "../types";
import { BindingsSpace } from "../types";
import { Num } from "./Num";

const { USER } = BindingsSpace;

/** A decoded value as the language has it: a number is a number, as in what
 *  a call returns. Inside a list or a tuple numbers are left as `bigint`. */
export function capturedValue(value: unknown): unknown {
  const inside = (each: unknown): unknown => {
    if (typeof each === "number") return BigInt(each);
    if (Array.isArray(each)) return each.map(inside);
    if (each && typeof each === "object")
      return Object.fromEntries(
        Object.entries(each).map(([name, v]) => [name, inside(v)]),
      );
    return each;
  };
  const read = inside(value);
  return typeof read === "bigint" ? Num.fromBigInt(read) : read;
}

/**
 * Convert decoded args (possibly a named object) to a positional array.
 */
export function argsToArray(
  args: readonly unknown[] | Record<string, unknown>,
): unknown[] {
  if (Array.isArray(args)) return args as unknown[];
  if (typeof args === "object" && args !== null) {
    return Object.values(args);
  }
  return [args];
}

/**
 * Recursively walk a DestructureSlot[] pattern and store captured values
 * as user bindings. Variable names are without `$`; the prefix is added
 * when storing.
 */
export function applyDestructure(
  slots: DestructureSlot[],
  args: unknown,
  contextName: string,
  bindingsManager: BindingsManager,
): void {
  const arr = argsToArray(args as readonly unknown[] | Record<string, unknown>);

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot === null) continue;
    if (slot === "...") {
      throw new ErrorException(
        `the ... rest marker is not supported in "${contextName}" captures — use holes (_) instead`,
      );
    }
    if (i >= arr.length) {
      throw new ErrorException(
        `destructure index ${i} out of bounds for "${contextName}" (${arr.length} args)`,
      );
    }
    if (typeof slot === "string") {
      bindingsManager.assignAt(
        bindingsManager.callDepth ?? 0,
        `$${slot}`,
        capturedValue(arr[i]) as any,
        USER,
      );
    } else {
      applyDestructure(slot, arr[i], contextName, bindingsManager);
    }
  }
}
