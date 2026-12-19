import { expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import {
  activeSimMode,
  type RelayHandler,
  registerRelayHandler,
} from "../../src/utils/simulation";

const handler = { id: "bridge" } as RelayHandler;
const withSim = (sim?: object) =>
  ({
    context: { modules: sim ? [{ name: "sim", ...sim }] : [] },
  }) as unknown as Module;

it("gives a relay handler to the simulation that is running, and only then", () => {
  const given: RelayHandler[] = [];
  const sim = { registerRelayHandler: (h: RelayHandler) => given.push(h) };

  for (const outside of [withSim(), withSim({ ...sim, mode: null })]) {
    expect(activeSimMode(outside)).toBeNull();
    registerRelayHandler(outside, handler);
  }
  expect(given).toEqual([]);

  const inside = withSim({ ...sim, mode: "revm" });
  expect(activeSimMode(inside)).toBe("revm");
  registerRelayHandler(inside, handler);
  expect(given).toEqual([handler]);
});
