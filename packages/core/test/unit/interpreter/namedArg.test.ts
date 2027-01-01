import { describe, it } from "bun:test";
import {
  abiResult,
  BindingsManager,
  BindingsSpace,
  NodeType,
  Num,
  text,
} from "@evmcrispr/sdk";
import { rawParam, runtimeValue } from "@evmcrispr/sdk/onchain";
import { expect } from "@evmcrispr/test-utils";
import { runParser } from "@evmcrispr/test-utils/evml";
import {
  createInterpreter,
  helperCacheKey,
  type InterpretCtx,
} from "../../../src/interpreter";
import { arrayExpressionParser } from "../../../src/parsers/array";

const makeInterpreter = () => {
  const ctx: InterpretCtx = {
    bindings: new BindingsManager(),
    chainId: 0,
    client: undefined,
    onError: "throw",
    resolveHelper: async () => undefined,
  };
  return createInterpreter(ctx);
};

const interpretArray = async (source: string): Promise<any> => {
  const node = runParser(arrayExpressionParser, source);
  return makeInterpreter().interpretNode(node);
};

describe("Interpreter - named args", () => {
  it("desugars a record literal to an entries array", async () => {
    const result = await interpretArray("[a:1 b:2]");
    expect(result).to.have.length(2);
    expect(result[0][0]).to.deep.equal(text("a"));
    expect(result[0][1].eq(new Num(1n))).to.be.true;
    expect(result[1][0]).to.deep.equal(text("b"));
    expect(result[1][1].eq(new Num(2n))).to.be.true;
  });

  it("nests records and arrays as record values", async () => {
    const result = await interpretArray('[meta:[id:1] tags:["x" "y"]]');
    expect(result[0][0]).to.deep.equal(text("meta"));
    expect(result[0][1][0][0]).to.deep.equal(text("id"));
    expect(result[1][1]).to.eql([text("x"), text("y")]);
  });

  it("throws on mixed record/positional elements", async () => {
    let error: Error | undefined;
    try {
      await interpretArray("[1 a:2]");
    } catch (e) {
      error = e as Error;
    }
    expect(error?.message).to.include("cannot mix record entries");
  });

  it("evaluates a stray NamedArg to its value", async () => {
    const { interpretNode } = makeInterpreter();
    const result = await interpretNode({
      type: NodeType.NamedArg,
      name: "opt",
      value: { type: NodeType.StringLiteral, value: "v" },
    } as any);
    expect(result).to.deep.equal(text("v"));
  });

  it("keeps checked types and exact numeric units distinct in the helper cache", () => {
    const key = (n: unknown) => helperCacheKey("h", [n], 1);
    const one = Num(1);
    for (const other of [
      one.withSigned(true),
      one.scale(10n),
      one.add(Num(1n, 10n ** 20n)),
      "1",
    ]) {
      expect(key(other)).to.not.equal(key(one));
      expect(key([other])).to.not.equal(key([one]));
    }
  });

  it("keys the helper cache distinctly for named vs positional args", () => {
    const positional = helperCacheKey("h", ["1", "2"], 1);
    const named = helperCacheKey("h", ["1", "2"], 1, undefined, [
      undefined,
      "opt",
    ]);
    const quoted = helperCacheKey("h", ["1", "opt:2"], 1);
    expect(named).to.not.equal(positional);
    expect(named).to.not.equal(quoted);
    expect(positional).to.not.equal(quoted);
  });
});

it("keeps typed tuple members distinct in the helper cache", () => {
  const key = (v: unknown) => helperCacheKey("h", [{ value: v }], 1);
  const hex = "0x0000000000000000000000000000000000000001";
  const values = ["address", "bytes20", "string"].map((type) =>
    abiResult([{ type }], hex),
  );
  expect(new Set(values.map(key)).size).to.equal(3);
  expect(key(Num(1))).to.not.equal(key(Num(1).withSigned(true)));
});

it("keeps typed values across assignments and nested expression reads", async () => {
  const bindings = new BindingsManager();
  const hex = "0x1212121212121212121212121212121212121212";
  bindings.setBinding("$x", [1n, hex], BindingsSpace.USER);
  expect(bindings.getBindingValue("$x", BindingsSpace.USER)).to.deep.equal([
    Num(1),
    { kind: "Address", value: hex },
  ]);
  bindings.assignAt(0, "$x", text(hex), BindingsSpace.USER);
  const { interpretValue } = createInterpreter({
    bindings,
    chainId: 0,
    client: undefined,
    onError: "throw",
    resolveHelper: async () => undefined,
  });
  const node = runParser(arrayExpressionParser, '[$x ["0x01" "0x1"]]');
  expect(await interpretValue(node)).to.deep.equal([
    { kind: "Text", value: hex },
    [
      { kind: "Bytes", value: "0x01" },
      { kind: "Text", value: "0x1" },
    ],
  ]);
});

it("keeps lists, booleans, and text distinct in cache keys", () => {
  const key = (...v: unknown[]) => helperCacheKey("h", v, 1);
  expect(key(true)).not.to.equal(key("true"));
  expect(key(["a,b"])).not.to.equal(key(["a", "b"]));
  expect(key("a:b")).not.to.equal(key("a", "b"));
});

it("keeps live children in bindings but refuses to evaluate them as known data", async () => {
  const bindings = new BindingsManager();
  const live = runtimeValue(rawParam("0x"), { type: "bool" }, "0x01");
  bindings.setBinding("$x", [1n, [live]], BindingsSpace.USER);
  expect(bindings.getBindingValue("$x", BindingsSpace.USER)).to.deep.equal([
    Num(1),
    [live],
  ]);
  const { interpretNode } = createInterpreter({
    bindings,
    chainId: 0,
    client: undefined,
    onError: "throw",
    resolveHelper: async () => undefined,
  });
  let error: unknown;
  try {
    await interpretNode(runParser(arrayExpressionParser, "[$x 1]"));
  } catch (e) {
    error = e;
  }
  expect(String(error)).to.include("runtime return values");
});

it("leaves a binding intact if its replacement cannot be normalized", () => {
  const bindings = new BindingsManager();
  bindings.assignAt(0, "$x", 1n, BindingsSpace.USER);
  expect(() =>
    bindings.assignAt(0, "$x", Number.MAX_SAFE_INTEGER + 1, BindingsSpace.USER),
  ).to.throw();
  expect(bindings.getBindingValue("$x", BindingsSpace.USER)).to.deep.equal(
    Num(1),
  );
});

it("keeps every literal typed when a module interprets a node", async () => {
  const result = await interpretArray('["text" "0xabc" "0x01" false]');
  expect(result).to.deep.equal([
    { kind: "Text", value: "text" },
    { kind: "Text", value: "0xabc" },
    { kind: "Bytes", value: "0x01" },
    false,
  ]);
});
