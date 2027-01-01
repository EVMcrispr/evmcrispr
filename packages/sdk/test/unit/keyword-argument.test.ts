import { expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import { type Node, type NodesInterpreters, NodeType } from "../../src/types";
import { defineCommand } from "../../src/utils/defineCommand";
import { text } from "../../src/utils/value";

const word = (value: string) => ({ type: NodeType.Bareword, value }) as Node;

const give = defineCommand({
  name: "give",
  args: [
    { name: "what", type: "any" },
    { name: "to", type: "keyword" },
    { name: "whom", type: "any" },
  ],
  async run(_module, args) {
    ran.push(args);
  },
});
const ran: unknown[] = [];
const run = (...args: string[]) =>
  give.run(
    { types: {} } as Module,
    { name: "give", args: args.map(word), opts: [] } as never,
    {
      interpretNode: async (node: { value: string }) => node.value,
    } as unknown as NodesInterpreters,
  );

it("takes a keyword written as it is, and nothing else in its place", async () => {
  await run("bread", "to", "ana");
  expect(ran).toEqual([{ what: text("bread"), to: "to", whom: text("ana") }]);
  await expect(run("bread", "into", "ana")).rejects.toThrow(
    'expected keyword "to", got "into"',
  );
  expect(ran).toHaveLength(1);
});

it("is documented by its own name", () => {
  expect(give.argDefs[1].description).toBe("Keyword `to`");
});
