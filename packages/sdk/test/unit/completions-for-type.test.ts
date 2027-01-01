import { describe, expect, it } from "bun:test";
import { BindingsManager } from "../../src/BindingsManager";
import { BindingsSpace, type Node } from "../../src/types";
import { Num } from "../../src/utils/Num";
import { type ArgType, completionsForType } from "../../src/utils/schema";
import { dataOf } from "../../src/utils/value";

const ADDRESS = "0x0000000000000000000000000000000000000001";
const variables = {
  $owner: ADDRESS,
  $short: "0x1234",
  $num: Num(1),
  $big: 2n,
  $digits: "3.5",
  $name: "alice",
  $literal: { type: "NumberLiteral", value: 4 },
  $text: { type: "StringLiteral", value: "4" },
};

const offered = async (type: ArgType, more: object = {}) => {
  const bindings = new BindingsManager();
  for (const [name, value] of Object.entries(variables))
    if (typeof value === "object" && "type" in value)
      bindings.setUnresolved(name, value as Node);
    else bindings.setBinding(name, dataOf(value), BindingsSpace.USER);
  const items = await completionsForType(type, {
    bindings,
    cache: new BindingsManager(),
    chainId: 100,
    nodeArgs: [],
    argIndex: 1,
    ...more,
  } as any);
  return items.map((item) => item.label);
};

describe("what is offered for an argument's type", () => {
  it("is the variables that hold such a value", async () => {
    expect(await offered("address")).toEqual(["$owner"]);
    expect(await offered("number")).toEqual([
      "$num",
      "$big",
      "$digits",
      "$literal",
    ]);
    expect(await offered("bool")).toEqual(["true", "false"]);
  });

  it("is each once when the argument takes several types", async () => {
    expect(await offered(["address", "number", "address"])).toEqual([
      "$owner",
      "$num",
      "$big",
      "$digits",
      "$literal",
    ]);
  });

  it("is the functions of the contract that are read, or those that are sent", async () => {
    const cache = new BindingsManager();
    const fn = (name: string, stateMutability: string) => ({
      type: "function",
      name,
      stateMutability,
      inputs: [],
      outputs: stateMutability === "view" ? [{ type: "uint256" }] : [],
    });
    cache.setBinding(
      `100:${ADDRESS}`,
      [
        fn("total", "view"),
        fn("poke", "nonpayable"),
        fn("fund", "payable"),
        { type: "event", name: "Poked", inputs: [] },
      ] as any,
      BindingsSpace.ABI,
    );
    const at = (address: string | undefined) => ({
      cache,
      nodeArgs: [{}],
      resolveNode: async () => address,
      offline: true,
    });
    expect(await offered("read-abi", at(ADDRESS))).toEqual([
      "total()(uint256)",
    ]);
    expect(await offered("write-abi", at(ADDRESS))).toEqual([
      "poke()",
      "fund()",
    ]);
    expect(await offered("write-abi", at("0x12"))).toEqual([]);
    expect(await offered("write-abi", at(undefined))).toEqual([]);
    // An ABI nobody fetched yet is not asked for while offline.
    expect(
      await offered("write-abi", {
        ...at(ADDRESS),
        cache: new BindingsManager(),
      }),
    ).toEqual([]);
  });
});
