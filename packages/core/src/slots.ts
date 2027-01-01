import type { DestructureSlot } from "@evmcrispr/sdk";

/** Adds to `into` the names of a pattern, `_` and `...` aside. */
export function slotNames(
  slots: readonly DestructureSlot[],
  into: string[],
): void {
  for (const slot of slots)
    if (Array.isArray(slot)) slotNames(slot, into);
    else if (typeof slot === "string" && slot !== "...") into.push(slot);
}
