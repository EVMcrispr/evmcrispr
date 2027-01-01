import { expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import { createOffchainOverlay } from "../../src/utils/offchain";
import {
  activeSimMode,
  type RelayHandler,
  registerRelayHandler,
  type SimulationSession,
} from "../../src/utils/simulation";

const handler = { id: "bridge" } as RelayHandler;
const within = (simulation?: Partial<SimulationSession>) =>
  ({ context: { modules: [], simulation } }) as unknown as Module;

it("gives a relay handler to the simulation that is running, and only then", () => {
  const given: RelayHandler[] = [];
  const outside = within();
  expect(activeSimMode(outside)).toBeNull();
  registerRelayHandler(outside, handler);
  expect(given).toEqual([]);

  const inside = within({
    mode: "revm",
    registerRelayHandler: (h) => void given.push(h),
  });
  expect(activeSimMode(inside)).toBe("revm");
  registerRelayHandler(inside, handler);
  expect(given).toEqual([handler]);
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
