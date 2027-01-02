import { describe, expect, test } from "bun:test";
import { encodeAbiParameters, type Hex, parseAbi } from "viem";
import { ErrorException } from "../../src/errors";
import type { Module } from "../../src/Module";
import { rawParam } from "../../src/onchain/erc8211";
import { liveRead } from "../../src/onchain/live";
import { uncheckedWord } from "../../src/onchain/narrow-words";
import { defineReadHelper } from "../../src/onchain/read-helper";
import { isRuntimeValue } from "../../src/onchain/smart-types";
import type {
  CompileCtx,
  HelperCompile,
  Scalar,
} from "../../src/onchain/types";
import {
  add,
  defineValueHelper,
  div,
  type Expression,
  eq,
  gt,
  knownToBe,
  mulDiv,
  orElse,
  orStop,
  plainOnly,
  pow,
  read,
  sub,
  when,
} from "../../src/onchain/value";
import { type Node, type NodesInterpreters, NodeType } from "../../src/types";
import { checkedInteger } from "../../src/utils/checkedArithmetic";
import { categoryOf } from "../../src/utils/compare";
import { coerceAbiValue } from "../../src/utils/encoders";
import { Num } from "../../src/utils/Num";
import { address, text } from "../../src/utils/value";

const abi = parseAbi([
  "function list() view returns (uint256[])",
  "function selector() view returns (bytes4)",
  "function digest() view returns (bytes32)",
  "function small() view returns (uint8)",
  "function count() view returns (uint256)",
  "function delta() view returns (int256)",
  "function pair() view returns (uint256, uint256)",
  "function data() view returns ((uint256 id, (address owner, uint8 level) held) item, bool ok)",
  "function name() view returns (string)",
  "function mixed() view returns (string, uint256)",
  "function held(address account) view returns (uint256)",
]);
const A = `0x${"11".repeat(20)}` as const;
const word = (value: bigint): Hex =>
  encodeAbiParameters([{ type: "int256" }], [value]);

/** A module whose client answers with `answers`, one after another. */
function moduleOf(answers: (Hex | Error)[]) {
  const asked: { to: string; data: Hex }[] = [];
  const module = {
    types: {},
    getClient: async () => ({
      call: async (call: { to: string; data: Hex }) => {
        asked.push(call);
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return { data: answer };
      },
    }),
  } as unknown as Module;
  return { module, asked };
}
const refused = () =>
  Object.assign(new Error("x"), { name: "RawContractError" });

const interpreters = {
  interpretNode: async (node: Node) => node.value,
} as unknown as NodesInterpreters;
const literal = (value: unknown): Node =>
  ({ type: NodeType.AddressLiteral, value }) as unknown as Node;

const compileOf = (made: unknown) =>
  (made as { compile: HelperCompile }).compile;
const helper = (value: () => Expression) =>
  defineValueHelper({ name: "it", args: [], value });
const plain = async (
  value: () => Expression,
  answers: (Hex | Error)[] = [],
) => {
  const { module, asked } = moduleOf(answers);
  const node = {
    type: NodeType.HelperFunctionExpression,
    name: "it",
    args: [],
  };
  const got = await helper(value)(module, node as never, interpreters);
  return { got: String(got), value: got, asked };
};
const compiled = (value: () => Expression): Promise<Scalar> =>
  compileOf(helper(value))(
    {
      module: moduleOf([]).module,
      interpreters,
      core: A,
      operators: A,
      hints: {},
    } as unknown as CompileCtx,
    { args: [] } as never,
  );

describe("the plain face", () => {
  test("selects explicit word zero even from a scalar response", async () => {
    const helper = defineReadHelper({
      name: "count",
      args: [],
      read: { abi, function: "count", on: () => A, word: 0 },
    });
    const { module } = moduleOf([word(42n)]);
    const got = await helper(
      module,
      { name: "count", args: [] } as never,
      interpreters,
    );
    expect(String(got)).toBe("42");
  });

  test("counts the words of a returned struct the same as the live read", async () => {
    const answer: Hex = `${word(23n)}${word(BigInt(A)).slice(2)}${word(7n).slice(2)}${word(1n).slice(2)}`;
    for (const [index, expected] of [23n, A, 7n, true].entries()) {
      const readData = defineReadHelper({
        name: "data",
        args: [],
        read: { abi, function: "data", on: () => A, word: index },
      });
      const { module } = moduleOf([answer]);
      const got = await readData(
        module,
        { name: "data", args: [] } as never,
        interpreters,
      );
      expect(String(got)).toBe(String(expected));
    }
  });

  test("keeps the signed output of a single read helper", async () => {
    const delta = defineReadHelper({
      name: "delta",
      args: [],
      returnType: "number",
      read: { abi, function: "delta", on: async () => A },
    });
    const { module } = moduleOf([word(1n)]);
    const value = await delta(
      module,
      { name: "delta", args: [] } as never,
      interpreters,
    );
    expect(checkedInteger(value).signed).toBe(true);
  });

  test("keeps positive signed reads and their sums signed", async () => {
    const rate = read(A, abi, "delta", [], { decimals: 1 });
    for (const expr of [rate, add(rate, 1n)]) {
      const { value } = await plain(() => expr, [word(10n)]);
      expect(checkedInteger(value).signed).toBe(true);
    }
  });

  test("calculates what the reads answer", async () => {
    const count = () => read(A, abi, "count");
    const delta = () => read(A, abi, "delta");
    expect((await plain(() => add(count(), 3n), [word(4n)])).got).toBe("7");
    expect((await plain(() => add(delta(), 3n), [word(-5n)])).got).toBe("-2");
    expect((await plain(() => mulDiv(count(), 10n, 4n), [word(3n)])).got).toBe(
      "7",
    );
    expect(
      (
        await plain(
          () => read(A, abi, "count", [], { decimals: 1 }),
          [word(15n)],
        )
      ).got,
    ).toBe("1.5");
  });

  test("a plain rate stays a decimal when passed to a whole-number ABI input", async () => {
    const { value } = await plain(
      () => read(A, abi, "count", [], { decimals: 2 }),
      [word(150n)],
    );
    expect(coerceAbiValue({ type: "uint256" }, value)).toBe(1n);
  });

  test("keeps the decimals of a number", async () => {
    const rate = read(A, abi, "count", [], { decimals: 2 });
    expect((await plain(() => sub(add(1n, rate), 1n), [word(50n)])).got).toBe(
      "0.5",
    );
    expect((await plain(() => pow(rate, 2n), [word(150n)])).got).toBe("2.25");
    expect((await plain(() => div(rate, 4n), [word(150n)])).got).toBe("0.37");
  });

  test("finds a value of the answer by its name", async () => {
    const answer = encodeAbiParameters(
      parseAbi([
        "function data() view returns ((uint256 id, (address owner, uint8 level) held) item, bool ok)",
      ])[0].outputs,
      [{ id: 7n, held: { owner: A, level: 3 } }, true],
    );
    for (const [name, value] of [
      ["id", "7"],
      ["owner", A],
      ["level", "3"],
      ["ok", "true"],
      [2, "3"],
    ] as const) {
      const read_ = () => read(A, abi, "data", [], { word: name });
      expect((await plain(read_, [answer])).got).toBe(value);
    }
  });

  test("a sum that a contract could not hold is an error", async () => {
    const most = word(-1n);
    await expect(
      plain(() => add(read(A, abi, "count"), 1n), [most]),
    ).rejects.toThrow("overflow");
  });

  test("a difference below zero is an error where there is no sign", async () => {
    const count = () => read(A, abi, "count");
    await expect(plain(() => sub(count(), 5n), [word(4n)])).rejects.toThrow(
      "overflow",
    );
    const delta = () => read(A, abi, "delta");
    expect((await plain(() => sub(delta(), 5n), [word(4n)])).got).toBe("-1");
  });

  test("reads once what is used twice, and not what is not chosen", async () => {
    const price = read(A, abi, "count");
    const other = read(A, abi, "delta");
    const { got, asked } = await plain(
      () => when(gt(price, 0n), other, price),
      [word(0n)],
    );
    expect(got).toBe("0");
    expect(asked).toHaveLength(1);
  });

  test("falls back only when the chain refuses", async () => {
    const value = () => orElse(read(A, abi, "count"), 9n);
    expect((await plain(value, [refused()])).got).toBe("9");
    expect((await plain(value, ["0x"])).got).toBe("9");
    await expect(
      plain(value, [new ErrorException("not the chain")]),
    ).rejects.toThrow("not the chain");
  });

  test("has the values that only it can have", async () => {
    const value = () =>
      plainOnly([read(A, abi, "count")], (n) => n.toBigInt() * 2n);
    expect((await plain(value, [word(4n)])).got).toBe("8");
  });
});

describe("the on-chain face", () => {
  const live = () => read(A, abi, "count");

  test("requires a boolean guard when a check runs on-chain", async () => {
    const guarded = () => orStop(live(), 1n, "guard", "revert");
    await expect(compiled(guarded)).rejects.toThrow("must be a boolean");
    await expect(plain(guarded)).rejects.toThrow("must be a boolean");
  });

  test("preserves the signed result of a choice between signed values", async () => {
    expect(
      await compiled(() => when(gt(live(), 0n), read(A, abi, "delta"), -1n)),
    ).toMatchObject({
      abiType: { type: "int256" },
    });
  });

  test("preserves a constant text branch as an ABI string, including hex text", async () => {
    const fallback = text("0xff");
    const result = await compiled(() =>
      when(gt(live(), 0n), read(A, abi, "name"), fallback),
    );
    const encoded = encodeAbiParameters([{ type: "string" }], ["0xff"]);
    expect(result).toMatchObject({ abiType: { type: "string" } });
    expect(JSON.stringify(result)).toContain(encoded.slice(2));
  });

  test("validates the address chosen from two constant addresses", async () => {
    const other = address(`0x${"22".repeat(20)}`);
    const result = await compiled(() =>
      when(gt(live(), 0n), address(A), other),
    );
    expect(result).toMatchObject({ abiType: { type: "address" } });
    if (!isRuntimeValue(result)) throw Error("expected a live address");
    expect(uncheckedWord(result.param)?.max).toBe((1n << 160n) - 1n);
  });

  test("compiles the same value", async () => {
    expect(await compiled(() => add(live(), 3n))).toMatchObject({
      kind: "runtime-value",
      abiType: { type: "uint256" },
    });
    expect(
      await compiled(() => read(A, abi, "count", [], { decimals: 18 })),
    ).toMatchObject({ kind: "runtime-value", scale: 18 });
  });

  test("a narrow read cannot narrow a wider fallback", async () => {
    const narrow = () => read(A, abi, "small");
    expect(await compiled(() => orElse(narrow(), 300n))).toMatchObject({
      abiType: { type: "uint256" },
    });
    expect(await compiled(() => orElse(narrow(), narrow()))).toMatchObject({
      abiType: { type: "uint8" },
    });
  });

  test("a scalar read cannot expose an array offset as a whole array", async () => {
    await expect(compiled(() => read(A, abi, "list"))).rejects.toThrow(
      /single|scalar/,
    );
  });

  test("a bytes4 result cannot represent a bytes32 fallback", async () => {
    await expect(
      compiled(() => orElse(read(A, abi, "selector"), read(A, abi, "digest"))),
    ).rejects.toThrow(/same byte width/);
  });

  test("does not mix values of two kinds", async () => {
    for (const other of [
      read(A, abi, "delta"),
      read(A, abi, "count", [], { decimals: 2 }),
      A,
    ])
      await expect(compiled(() => orElse(live(), other))).rejects.toThrow(
        "not of one kind",
      );
    await expect(
      compiled(() => mulDiv(read(A, abi, "delta"), 1n, 1n)),
    ).rejects.toThrow("without a sign");
  });

  test("has no fallback where only the plain face has one", async () => {
    const { param } = (await compiled(live)) as { param: unknown };
    expect(
      await compiled(() =>
        orElse(
          live(),
          plainOnly([], () => 1n),
        ),
      ),
    ).toMatchObject({ kind: "runtime-value", param });
    await expect(
      compiled(() =>
        orElse(
          live(),
          plainOnly([], () => 1n, "no loops"),
        ),
      ),
    ).rejects.toThrow("no loops");
    await expect(compiled(() => plainOnly([], () => 1n))).rejects.toThrow(
      "only the plain form",
    );
  });
});

test("arguments are values, and the fixed ones what they are", async () => {
  const seen: unknown[] = [];
  const held = defineValueHelper({
    name: "held",
    args: [
      { name: "who", type: "address" },
      { name: "market", type: "address" },
    ],
    fixed: ["market"],
    resolve: { market: () => A },
    value: ({ who, market }) => {
      seen.push(typeof who, market);
      return read(market, abi, "held", [who]);
    },
  });
  const { module, asked } = moduleOf([word(1n)]);
  const args = [literal(A), literal(`0x${"22".repeat(20)}`)];
  await held(module, { name: "held", args } as never, interpreters);
  expect(seen).toEqual(["object", address(A)]);
  expect(asked[0]).toMatchObject({ to: A });

  const ctx = { module, interpreters, core: A } as unknown as CompileCtx;
  await expect(
    compileOf(held)(ctx, { args: [literal("hello"), args[1]] } as never),
  ).rejects.toThrow("<who> must be a valid address");
  await expect(
    compileOf(held)(ctx, {
      args: [
        args[0],
        {
          type: NodeType.Bareword,
          __evmcrisprOperand: liveRead(rawParam("0x"), "address"),
        },
      ],
    } as never),
  ).rejects.toThrow("<market> of @held! must be known");
});

test("a value that is not clear is refused when it is written", () => {
  expect(() => read(A, abi, "gone")).toThrow("no function gone");
  expect(() => read(A, abi, "held")).toThrow("takes 1 argument(s)");
  expect(() => read(A, abi, "pair")).toThrow("not clear");
  expect(() => read(A, abi, "pair", [], { word: 2 })).toThrow("not clear");
  expect(() => read(A, abi, "mixed", [], { word: 1 })).toThrow("one word");
  expect(() =>
    defineValueHelper({
      name: "x",
      args: [],
      // @ts-expect-error Runtime validation for callers without TypeScript.
      fixed: ["y"],
      value: () => read(A, abi, "count"),
    }),
  ).toThrow("no argument y");
});

test("only a value that is known is known to be another", () => {
  expect(knownToBe(A, A)).toBe(true);
  expect(knownToBe(A, `0x${"22".repeat(20)}`)).toBe(false);
  expect(knownToBe(read(A, abi, "count"), 1n)).toBe(false);
});

test("the plain face can say a name for the value", async () => {
  const state = defineValueHelper({
    name: "state",
    args: [],
    value: () => read(A, abi, "count"),
    show: (n) => ["Unset", "Done"][Number(n)],
  });
  const node = { name: "state", args: [] } as never;
  const { module } = moduleOf([word(1n)]);
  expect(await state(module, node, interpreters)).toEqual(text("Done"));
});

test("the plain face stops with a message where something does not hold", async () => {
  const count = read(A, abi, "count");
  const value = () => orStop(count, eq(count, 5n), "it is not five");
  expect((await plain(value, [word(5n)])).got).toBe("5");
  await expect(plain(value, [word(6n)])).rejects.toThrow("it is not five");
});

test("the on-chain face is refused away from the chain it reads", async () => {
  const made = defineValueHelper({
    name: "it",
    args: [],
    chain: 1,
    value: () => read(A, abi, "count"),
  });
  const ctx = { module: { getChainId: async () => 100 } };
  await expect(
    compileOf(made)(ctx as unknown as CompileCtx, { args: [] } as never),
  ).rejects.toThrow("@it! reads Ethereum");
});

test("the read ABI determines the text kind even with no declared helper return type", async () => {
  const name = defineReadHelper({
    name: "name",
    args: [],
    read: { abi, function: "name", on: async () => A },
  });
  const data = encodeAbiParameters([{ type: "string" }], ["0xff"]);
  const { module } = moduleOf([data]);
  const result = await name(
    module,
    { name: "name", args: [] } as never,
    interpreters,
  );
  expect(categoryOf(result)).toBe("String");
  expect(
    categoryOf((await plain(() => read(A, abi, "name"), [data])).value),
  ).toBe("String");
});

test("read helpers check a default contract before using its address", async () => {
  const compile = (
    target: ReturnType<typeof text> | ReturnType<typeof address>,
  ) =>
    compileOf(
      defineReadHelper({
        name: "count",
        args: [{ name: "target", type: "address", optional: true }],
        read: { abi, function: "count", on: "target", defaults: { target } },
      }),
    )(
      {
        module: moduleOf([]).module,
        interpreters,
        core: A,
        operators: A,
        hints: {},
      } as unknown as CompileCtx,
      { args: [] } as never,
    );
  await expect(compile(address(A))).resolves.toMatchObject({
    abiType: { type: "uint256" },
  });
  await expect(compile(text(A))).rejects.toThrow("address");
});

test("compiled fixed arguments have the same kind as on the plain face", async () => {
  const helper = defineValueHelper({
    name: "description",
    args: [{ name: "description", type: "string" }],
    fixed: ["description"],
    value: ({ description }) => text(description.value.toUpperCase()),
  });
  const ctx = {
    module: moduleOf([]).module,
    interpreters,
    core: A,
    operators: A,
    hints: {},
  } as unknown as CompileCtx;
  expect(
    await compileOf(helper)(ctx, { args: [literal(Num(4))] } as never),
  ).toEqual(text("4"));
});

test("compiled reads validate known inputs before resolving them", async () => {
  const helper = defineReadHelper({
    name: "held",
    args: [{ name: "who", type: "address" }],
    read: {
      abi,
      function: "held",
      on: () => A,
      args: ["who"],
      resolve: { who: () => A },
    },
  });
  const ctx = {
    module: moduleOf([]).module,
    interpreters,
    core: A,
    operators: A,
    hints: {},
  } as unknown as CompileCtx;
  await expect(
    compileOf(helper)(ctx, { args: [literal(true)] } as never),
  ).rejects.toThrow("must be a valid address");
});
