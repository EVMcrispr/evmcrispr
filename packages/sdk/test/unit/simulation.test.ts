import { expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import { createOffchainOverlay } from "../../src/utils/offchain";
import {
  activeSimMode,
  type SimulationSession,
} from "../../src/utils/simulation";

const within = (simulation?: Partial<SimulationSession>) =>
  ({ context: { modules: [], simulation } }) as unknown as Module;

it("says what a simulation runs on, and only inside one", () => {
  expect(activeSimMode(within())).toBeNull();
  expect(activeSimMode(within({ mode: "revm" }))).toBe("revm");
});

it("puts the recorded off-chain effects back, also those added to a map in place", () => {
  const overlay = createOffchainOverlay();
  overlay.set("queue", new Map([["a", { by: ["x"] }]]));
  const restore = overlay.checkpoint();
  overlay.update<Map<string, { by: string[] }>>("queue", (queue) => {
    queue!.get("a")!.by.push("y");
    return queue!.set("b", { by: [] });
  });
  overlay.set("other", 1);
  restore();
  expect(overlay.get<unknown>("queue")).toEqual(
    new Map([["a", { by: ["x"] }]]),
  );
  expect(overlay.get("other")).toBeUndefined();
});
