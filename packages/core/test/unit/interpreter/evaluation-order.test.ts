import { describe, expect, it } from "bun:test";
import { BindingsManager, dataOf, NodeType } from "@evmcrispr/sdk";
import { createInterpreter } from "../../../src/interpreter";
import { parseScript } from "../../../src/parsers/script";

/** Evaluates the array `set` takes, with helpers that take a while; what
 *  each did, in order. `@far` is the one that may change the chain. */
async function order(array: string): Promise<{ log: string[]; value: any }> {
  const log: string[] = [];
  const { interpretNode } = createInterpreter({
    bindings: new BindingsManager(),
    chainId: 1,
    client: undefined,
    onError: "throw",
    runsAlone: (h) => h.name === "far",
    resolveHelper: async (h, { interpretNodes }) => {
      log.push(`${h.name} starts`);
      await interpretNodes(h.args);
      await Bun.sleep(1);
      log.push(`${h.name} ends`);
      return h.name;
    },
  });
  const node = parseScript(`set $x ${array}`).ast.body[0] as any;
  const arg = node.args.find((a: any) => a.type === NodeType.ArrayExpression);
  return { log, value: await interpretNode(arg) };
}

describe("evaluation order", () => {
  it("evaluates values side by side", async () => {
    const { log, value } = await order("[@a() @b()]");
    expect(log).toEqual(["a starts", "b starts", "a ends", "b ends"]);
    expect(value).toEqual(dataOf(["a", "b"]));
  });

  it("evaluates them one after another beside a helper that may change the chain", async () => {
    const { log, value } = await order("[@a() @far() @b()]");
    expect(log).toEqual([
      "a starts",
      "a ends",
      "far starts",
      "far ends",
      "b starts",
      "b ends",
    ]);
    expect(value).toEqual(dataOf(["a", "far", "b"]));
  });

  it("finds that helper inside another value, and in a record", async () => {
    const nested = await order("[@a(@far()) [@b()]]");
    expect(nested.log.indexOf("a ends")).toBeLessThan(
      nested.log.indexOf("b starts"),
    );
    // An array stays one value of the array it is in.
    expect(nested.value).toEqual(dataOf(["a", ["b"]]));

    const record = await order("[x:@a() y:@far()]");
    expect(record.log).toEqual([
      "a starts",
      "a ends",
      "far starts",
      "far ends",
    ]);
    expect(record.value).toEqual(
      dataOf([
        ["x", "a"],
        ["y", "far"],
      ]),
    );
  });
});
