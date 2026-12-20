import { expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import { type NodesInterpreters, NodeType } from "../../src/types";
import { defineCommand } from "../../src/utils/defineCommand";

const seen: unknown[] = [];
const command = defineCommand({
  name: "go",
  args: [],
  opts: [{ name: "now", type: "bool" }],
  async run(_module, _args, { opts }) {
    seen.push(opts.now);
  },
});
const run = (value?: unknown) =>
  command.run(
    { types: {} } as Module,
    {
      name: "go",
      args: [],
      opts:
        value === undefined
          ? []
          : [{ name: "now", value: { type: NodeType.Bareword, value } }],
    } as never,
    {
      interpretNode: async (node: { value: unknown }) => node.value,
    } as unknown as NodesInterpreters,
  );

it("gives a bool option as a boolean, and takes no text for one", async () => {
  for (const value of [true, false, undefined]) await run(value);
  expect(seen).toEqual([true, false, undefined]);
  await expect(run("true")).rejects.toThrow("--now must be a boolean");
});
