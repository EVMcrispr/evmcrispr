import { expect, it } from "bun:test";
import type { Module } from "../../src/Module";
import { rawParam } from "../../src/onchain/erc8211";
import { liveRead } from "../../src/onchain/live";
import type { HelperFunctionNode, NodesInterpreters } from "../../src/types";
import { NodeType } from "../../src/types";
import { argument, checkResult } from "../../src/utils/authoring";
import { defineCommand } from "../../src/utils/defineCommand";
import { defineHelper } from "../../src/utils/defineHelper";
import { validateArgType } from "../../src/utils/schema";
import { bytes, dataOf, text } from "../../src/utils/value";

const hex = "0x1111111111111111111111111111111111111111";
const interpret = (value: unknown) =>
  ({
    interpretNode: async () => value,
    interpretNodes: async () => [value],
  }) as NodesInterpreters;
const call = { name: "kind", args: [{}] } as HelperFunctionNode;

it("keeps the input kind in both orders of a string and bytes union", async () => {
  for (const type of [
    ["string", "bytes"],
    ["bytes", "string"],
  ]) {
    const helper = defineHelper({
      name: "kind",
      args: [{ name: "x", type }],
      returnType: "string",
      async run(_, { x }) {
        return text(typeof x === "object" && "kind" in x ? x.kind : "missing");
      },
    });
    for (const [input, kind] of [
      [text(hex), "Text"],
      [bytes(hex), "Bytes"],
      ["0x1234", "Bytes"],
    ] as const) {
      const value = await helper(
        { types: {} } as Module,
        call,
        interpret(input),
      );
      expect(value).toEqual(text(kind));
    }
  }
});

it("checks actual return kinds even for an untyped caller", async () => {
  const helper = defineHelper({
    name: "kind",
    args: [],
    returnType: ["bytes", "bool"],
    async run() {
      return text("0x01");
    },
  } as never);
  await expect(
    helper({ types: {} } as Module, { ...call, args: [] }, interpret(false)),
  ).rejects.toThrow("return");
});

it("checks live ABI kinds before passing a runtime field to a module", () => {
  const value = liveRead(rawParam("0x"), "bool");
  const field = { name: "limit", type: "number", runtime: true };
  expect(() => argument(field, value)).toThrow("bool");
  expect(() => argument(field, [value])).toThrow("number");
  expect(argument({ ...field, type: ["number", "bool"] }, value)).toBe(value);
  expect(argument({ ...field, type: "array" }, [value])).toEqual([value]);
});
it("validates the original kind for custom arguments", () => {
  const seen: unknown[] = [];
  validateArgType("role", bytes(hex), "role", {
    role: {
      validate(_, value) {
        seen.push(value);
      },
    },
  });
  expect(seen).toEqual([dataOf(bytes(hex))]);
});
it("rejects raw leaves even inside untyped helper results", () => {
  expect(() => checkResult("raw", "array", ["plain"] as never)).toThrow(
    "return",
  );
  expect(() => checkResult("raw", "any", "plain" as never)).toThrow("return");
});

const stub = { types: {} } as Module;
const commandCall = { ...call, opts: [] } as never;
it("keeps omitted arguments and options absent even with Object method names", async () => {
  const command = defineCommand({
    name: "kind",
    args: [{ name: "toString", type: "string", optional: true }],
    opts: [{ name: "constructor", type: "string" }],
    async run(_, args, { opts }) {
      expect(args.toString).toBeUndefined();
      expect(opts.constructor).toBeUndefined();
      expect(Object.keys(opts)).toEqual([]);
    },
  });
  await command.run(
    stub,
    { ...call, args: [], opts: [] } as never,
    interpret(false),
  );
});

it("does not mistake an inherited property for a helper argument", async () => {
  const helper = defineHelper({
    name: "kind",
    args: [{ name: "constructor", type: "string", optional: true }],
    async run(_, args) {
      return args.constructor === undefined;
    },
  });
  expect(await helper(stub, { ...call, args: [] }, interpret(false))).toBe(
    true,
  );
});

it("passes __proto__ through as an ordinary field", async () => {
  const helper = defineHelper({
    name: "kind",
    args: [{ name: "__proto__", type: "string" }],
    async run(_, args) {
      return (
        Object.getOwnPropertyDescriptor(args, "__proto__")?.value.value ===
        "hello"
      );
    },
  });
  expect(await helper(stub, call, interpret(text("hello")))).toBe(true);
});
it("validates the evaluated branch of a syntax union", async () => {
  const helper = defineHelper({
    name: "kind",
    args: [{ name: "x", type: ["helper", "number"] }],
    async run() {
      return true;
    },
  });
  await expect(helper(stub, call, interpret(false))).rejects.toThrow("number");
  const command = defineCommand({
    name: "kind",
    args: [{ name: "x", type: ["command", "number"] }],
    async run() {},
  });
  await expect(
    command.run(stub, commandCall, interpret(false)),
  ).rejects.toThrow("number");
});
it("refuses missing required values before invoking run", async () => {
  const helper = defineHelper({
    name: "kind",
    args: [
      { name: "x", type: "number", optional: true },
      { name: "y", type: "number" },
    ],
    async run() {
      return true;
    },
  });
  await expect(helper(stub, call, interpret(1))).rejects.toThrow("y");
  const command = defineCommand({
    name: "kind",
    args: [{ name: "x", type: "any" }],
    async run() {},
  });
  await expect(
    command.run(stub, commandCall, interpret(undefined)),
  ).rejects.toThrow("x");
});
it("permits absent optional variable names", async () => {
  const helper = defineHelper({
    name: "kind",
    args: [{ name: "x", type: "variable", optional: true }],
    async run(_, { x }) {
      return x === undefined;
    },
  });
  expect(await helper(stub, { ...call, args: [] }, interpret(false))).toBe(
    true,
  );
});
it("passes lazy command inputs as syntax", async () => {
  const command = defineCommand({
    name: "kind",
    args: [{ name: "x", type: "any", lazy: true }],
    async run(_, { x }) {
      expect(x).toBe(call.args[0]);
    },
  });
  await command.run(stub, commandCall, interpret(false));
});
it("supplies every callback in a rest field", async () => {
  const helper = defineHelper({
    name: "kind",
    args: [{ name: "items", type: "helper", rest: true }],
    async run(_, { items }) {
      return (
        items.length === 2 && items.every((item) => typeof item === "function")
      );
    },
  });
  const ref = {
    type: NodeType.HelperFunctionExpression,
    name: "foo",
    args: [],
  } as HelperFunctionNode;
  expect(
    await helper(stub, { ...call, args: [ref, ref] }, interpret(false)),
  ).toBe(true);
});
it("honors record, custom and optional return alternatives", async () => {
  const record = defineHelper({
    name: "kind",
    returnType: "record",
    args: [],
    async run() {
      return [[text("x"), true]];
    },
  });
  expect(await record(stub, { ...call, args: [] }, interpret(false))).toEqual([
    [text("x"), true],
  ]);
  const custom = defineHelper({
    name: "kind",
    returnType: "slug",
    args: [],
    async run() {
      return text("demo");
    },
  });
  let checked = false;
  expect(
    await custom(
      {
        types: {
          slug: {
            validate() {
              checked = true;
            },
          },
        },
      } as unknown as Module,
      { ...call, args: [] },
      interpret(false),
    ),
  ).toEqual(text("demo"));
  expect(checked).toBe(true);
  checkResult("kind", ["any", "bool"], undefined);
});

it("forwards the typed result itself to the next helper", async () => {
  const known = text("0x01");
  const helper = defineHelper({
    name: "echo",
    args: [{ name: "input", type: "any" }],
    returnType: "any",
    async run(_, { input }) {
      return input;
    },
  });
  const result = await helper({ types: {} } as Module, call, interpret(known));
  expect(result).toBe(known);
});
