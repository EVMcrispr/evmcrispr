import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import "../setup";
import { expect, test } from "bun:test";
import { encodeResolve } from "@evmcrispr/sdk/onchain";
import {
  COLLECTIONS_ADDRESS,
  EXPRESSIONS_ADDRESS,
} from "@evmcrispr/sdk/onchain/compiler";
import { getPublicClient } from "@evmcrispr/test-utils";
import { createInterpreter } from "@evmcrispr/test-utils/evml";
import {
  compileExpression,
  installAssertionsCore,
  installConstantMock,
  installSelectorMock,
} from "@evmcrispr/test-utils/onchain";
import { encodeAbiParameters, getAddress, type Hex } from "viem";
import cases from "../../../../docs/evml/conformance.json";

// One word, all ones, read as two types: int256 -1 and the largest uint256.
const WORD = getAddress("0x00000000000000000000000000000000000d0601");
const FIVE = getAddress("0x00000000000000000000000000000000000d0602");
const MINUS_ONE = `${WORD}::!{v()(int256)}`;
const LARGEST = `${WORD}::!{v()(uint256)}`;
const UINT_FIVE = `${FIVE}::!{v()(uint256)}`;

const HIGH = getAddress("0x00000000000000000000000000000000000d0613");
const MAX_SIGNED = getAddress("0x00000000000000000000000000000000000d0614");
const firstHigh = 1n << 255n;
const uintMax = (1n << 256n) - 1n;

const setup = async () => {
  const client = getPublicClient();
  await installAssertionsCore(client);
  const uint = (value: bigint) =>
    encodeAbiParameters([{ type: "uint256" }], [value]);
  await installConstantMock(client, WORD, uint(uintMax));
  await installConstantMock(client, FIVE, uint(5n));
  await installConstantMock(client, HIGH, uint(firstHigh));
  await installConstantMock(client, MAX_SIGNED, uint(firstHigh - 1n));
  return client;
};

function comparisons(
  client: ReturnType<typeof getPublicClient>,
  preamble = "",
) {
  const nested = async (comparison: string) => {
    const { operand, ctx } = await compileExpression(`@bool!(${comparison})`, {
      preamble,
    });
    if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
    const { data } = await client.call({
      to: ctx.core,
      data: encodeResolve(operand.param),
    });
    return BigInt(data!);
  };
  const assertion = async (comparison: string) => {
    const [action] = (await createInterpreter(
      `${preamble}\nassert ${comparison.startsWith("@") ? comparison : `[${comparison}]`}`,
      client,
    ).interpret()) as unknown as { to: `0x${string}`; data: `0x${string}` }[];
    return { to: action.to, data: action.data };
  };
  const check = async (comparison: string, expected: boolean) => {
    expect(await nested(comparison), comparison).toBe(expected ? 1n : 0n);
    // A false assertion must compile successfully and fail on the EVM.
    const action = await assertion(comparison);
    if (expected) await client.call(action);
    else await expect(client.call(action), comparison).rejects.toThrow();
  };

  const traceCalls = async (comparison: string) => {
    type Frame = { to?: string; calls?: Frame[]; error?: string };
    const call = await assertion(comparison);
    const trace = (await client.request({
      method: "debug_traceCall",
      params: [call, "latest", { tracer: "callTracer" }],
    } as never)) as unknown as Frame;
    expect(trace.error, comparison).toBeUndefined();
    const frames = (f: Frame): Frame[] => [
      f,
      ...(f.calls ?? []).flatMap(frames),
    ];
    const all = frames(trace);
    return (address: string) =>
      all.filter((f) => f.to?.toLowerCase() === address.toLowerCase()).length;
  };
  return { check, assertion, nested, traceCalls };
}

test("a word is never compared as the number of another sign", async () => {
  const { check, assertion } = comparisons(await setup());
  for (const [comparison, want] of [
    [`${MINUS_ONE} < 5`, true],
    [`${MINUS_ONE} == -1`, true],
    [`${MINUS_ONE} < ${UINT_FIVE}`, true],
    [`${MINUS_ONE} == ${UINT_FIVE}`, false],
    [`${LARGEST} > 5`, true],
    // Numbers no int256 holds, and a negative no uint256 does.
    [`${MINUS_ONE} == ${uintMax}`, false],
    [`${LARGEST} == -1`, false],
    [`${LARGEST} != -1`, true],
    [`${MINUS_ONE} != ${uintMax}`, true],
    [`${UINT_FIVE} == 0x05`, true],
    [`0x05 == ${UINT_FIVE}`, true],
    [`0x05 != ${UINT_FIVE}`, false],
    [`${UINT_FIVE} > -0.5`, true],
    [`-0.5 < ${UINT_FIVE}`, true],
    [`${UINT_FIVE} <= -0.5`, false],
    [`-0.5 >= ${UINT_FIVE}`, false],
    [`${UINT_FIVE} < -0.5`, false],
    [`-0.5 > ${UINT_FIVE}`, false],
    [`${UINT_FIVE} >= -0.5`, true],
    [`-0.5 <= ${UINT_FIVE}`, true],
    [`${MINUS_ONE} < 0.5`, true],
    [`0.5 <= ${MINUS_ONE}`, false],
    [`${UINT_FIVE} >= 5.5`, false],
    [`4.5 >= ${UINT_FIVE}`, false],
    [`${WORD}::!{v()(bytes32)} != 0xff`, true],
    // The unsigned side is only known to be too large when it is read.
    [`${LARGEST} == ${MINUS_ONE}`, false],
    [`${MINUS_ONE} != ${LARGEST}`, true],
    [`${FIVE}::!{v()(int256)} == ${UINT_FIVE}`, true],
    [`[1 [${UINT_FIVE} 3]] == [1 [5 3]]`, true],
    [`[1 [${UINT_FIVE} 3]] != [1 [4 3]]`, true],
    [`[1 [${MINUS_ONE}]] == [1 [${LARGEST}]]`, false],
  ] as const) {
    await check(comparison, want);
  }

  const orderings = {
    "<": (a: bigint, b: bigint) => a < b,
    "<=": (a: bigint, b: bigint) => a <= b,
    ">": (a: bigint, b: bigint) => a > b,
    ">=": (a: bigint, b: bigint) => a >= b,
  };
  const signedFive = `${FIVE}::!{v()(int256)}`;
  const signedMax = `${MAX_SIGNED}::!{v()(int256)}`;
  const signedMin = `${HIGH}::!{v()(int256)}`;
  const high = `${HIGH}::!{v()(uint256)}`;
  for (const [left, a, right, b] of [
    [MINUS_ONE, -1n, LARGEST, uintMax],
    [MINUS_ONE, -1n, UINT_FIVE, 5n],
    [signedMin, -firstHigh, high, firstHigh],
    [signedMax, firstHigh - 1n, high, firstHigh],
    [signedMax, firstHigh - 1n, UINT_FIVE, 5n],
    [signedFive, 5n, UINT_FIVE, 5n],
    [signedFive, 5n, String(firstHigh), firstHigh],
    [MINUS_ONE, -1n, String(uintMax), uintMax],
    ["-1", -1n, LARGEST, uintMax],
    [String(-firstHigh), -firstHigh, UINT_FIVE, 5n],
  ] as const) {
    for (const [op, compare] of Object.entries(orderings)) {
      await check(`${left} ${op} ${right}`, compare(a, b));
      await check(`${right} ${op} ${left}`, compare(b, a));
    }
  }
  await expect(assertion(`@near!(${MINUS_ONE} ${uintMax} 0)`)).rejects.toThrow(
    "int256",
  );
  await expect(assertion(`${LARGEST} > ${-firstHigh - 1n}`)).rejects.toThrow(
    "int256",
  );
  await expect(assertion(`${MINUS_ONE} < ${uintMax + 1n}`)).rejects.toThrow(
    "uint256",
  );
});

test("a single dynamic return must start at 0x20, including before a lens", async () => {
  const client = await setup();
  const { check, assertion, nested } = comparisons(client);
  const target = getAddress("0x00000000000000000000000000000000000d0618");
  const values = `${target}::!{values()(uint256[])}`;
  const reject = async (comparison: string) => {
    const action = await assertion(comparison);
    await expect(nested(comparison), comparison).rejects.toThrow();
    await expect(client.call(action), comparison).rejects.toThrow();
  };
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "uint256" }], [0n]),
  );
  await reject(`${values} == []`);
  await reject(`${values} != [1]`);
  await reject(`${values} == ${values}`);
  await reject(`${target}::!{s()(string)} == ""`);

  // The head is valid for this two-output view, but not a single array.
  await installConstantMock(
    client,
    target,
    encodeAbiParameters(
      [{ type: "uint256[]" }, { type: "uint256" }],
      [[5n], 0n],
    ),
  );
  await check(`${target}::!{values()(uint256[],uint256)}[$ _] == [5]`, true);
  await reject(`${values} == [5]`);
  await reject(`${values}[[$]] == 5`);
  await check(`${target}::!{values()(uint256[],uint256)}[[$] _] == 5`, true);
  await installConstantMock(
    client,
    target,
    encodeAbiParameters(
      [{ type: "address[]" }, { type: "uint256" }],
      [[FIVE], 0n],
    ),
  );
  const next = "::!{v()(uint256)} == 5";
  await check(`${target}::!{targets()(address[],uint256)}[[$] _]${next}`, true);
  await reject(`${target}::!{targets()(address[])}[[$]]${next}`);
  const canonical = encodeAbiParameters([{ type: "uint256[]" }], [[5n]]);
  await installConstantMock(client, target, `${canonical}${"f".repeat(64)}`);
  await check(`${values} == [5]`, true);
});

test("live arrays compare the actual lengths of nested fixed and dynamic rows", async () => {
  const client = await setup();
  const { check, assertion, traceCalls } = comparisons(client);
  const a = getAddress("0x00000000000000000000000000000000000d0619");
  const b = getAddress("0x00000000000000000000000000000000000d0620");
  const read = (address: string, type: string) =>
    `${address}::!{rows()(${type})}`;
  const rows = `${read(a, "int8[2][]")} == ${read(b, "uint256[][]")}`;
  const fixed = async (values: [number, number][]) =>
    installConstantMock(
      client,
      a,
      encodeAbiParameters([{ type: "int8[2][]" }], [values]),
    );
  const dynamic = async (values: bigint[][]) =>
    installConstantMock(
      client,
      b,
      encodeAbiParameters([{ type: "uint256[][]" }], [values]),
    );
  await fixed([
    [1, 2],
    [3, 4],
  ]);
  await dynamic([
    [1n, 2n],
    [3n, 4n],
  ]);
  await check(rows, true);
  const converted = await traceCalls(rows);
  expect(converted(a)).toBe(1);
  expect(converted(b)).toBe(1);
  expect(converted(COLLECTIONS_ADDRESS)).toBeGreaterThan(0);
  await check(`${read(b, "uint256[][]")} != ${read(a, "int8[2][]")}`, false);
  await dynamic([[1n], [2n, 3n, 4n]]);
  await check(rows, false);
  await installConstantMock(
    client,
    b,
    encodeAbiParameters(
      [{ type: "int16[2][]" }],
      [
        [
          [1, 2],
          [3, 4],
        ],
      ],
    ),
  );
  const direct = await traceCalls(
    `${read(a, "int8[2][]")} == ${read(b, "int16[2][]")}`,
  );
  expect(direct(COLLECTIONS_ADDRESS)).toBe(0);
  await installConstantMock(
    client,
    b,
    encodeAbiParameters([{ type: "int16[1][]" }], [[[1], [3]]]),
  );
  await check(`${read(a, "int8[2][]")} == ${read(b, "int16[1][]")}`, false);
  await dynamic([
    [1n, 2n],
    [4n, 3n],
  ]);
  await check(rows, false);
  await fixed([]);
  await dynamic([]);
  await check(rows, true);
  await check(`${read(a, "int8[]")} == ${read(b, "uint256[][]")}`, true);
  await fixed([[-1, 2]]);
  await dynamic([[uintMax, 2n]]);
  await check(rows, false);
  await expect(
    assertion(`${read(a, "int8[2][]")} == ${read(b, "bool[][]")}`),
  ).rejects.toThrow("array element types");

  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "string[2][][]" }], [[[["a", "b"]], []]]),
  );
  await installConstantMock(
    client,
    b,
    encodeAbiParameters([{ type: "string[][][]" }], [[[["a", "b"]], []]]),
  );
  await check(
    `${read(a, "string[2][][]")} == ${read(b, "string[][][]")}`,
    true,
  );
  // The fixed dimension is at a different depth on each side.
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "uint256[2][][]" }], [[[[1n, 2n]]]]),
  );
  await installConstantMock(
    client,
    b,
    encodeAbiParameters([{ type: "uint256[][1][]" }], [[[[1n, 2n]]]]),
  );
  await check(
    `${read(a, "uint256[2][][]")} == ${read(b, "uint256[][1][]")}`,
    true,
  );
  // An empty string and an empty array have identical ABI words.
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "string[]" }], [[""]]),
  );
  await installConstantMock(
    client,
    b,
    encodeAbiParameters([{ type: "string[][]" }], [[[]]]),
  );
  await check(`${read(a, "string[]")} != ${read(b, "string[][]")}`, true);
});

test("two live arrays compare by value across integer types and encodings", async () => {
  const client = await setup();
  const { check, assertion, nested, traceCalls } = comparisons(
    client,
    "load lang",
  );
  const a = getAddress("0x00000000000000000000000000000000000d0616");
  const b = getAddress("0x00000000000000000000000000000000000d0617");
  const read = (address: string, type: string) =>
    `${address}::!{values()(${type})}`;
  const left = read(a, "int256[]");
  const right = read(b, "uint256[]");
  const numbers = (signed: bigint[], unsigned: bigint[]) =>
    Promise.all([
      installConstantMock(
        client,
        a,
        encodeAbiParameters([{ type: "int256[]" }], [signed]),
      ),
      installConstantMock(
        client,
        b,
        encodeAbiParameters([{ type: "uint256[]" }], [unsigned]),
      ),
    ]);
  for (const [signed, unsigned, equal] of [
    [[], [], true],
    [[0n, 5n, firstHigh - 1n], [0n, 5n, firstHigh - 1n], true],
    [[3n, 5n], [5n, 3n], false],
    [[3n], [3n, 5n], false],
    [[3n, -1n], [3n, uintMax], false],
    [[-firstHigh], [firstHigh], false],
  ] as [bigint[], bigint[], boolean][]) {
    await numbers(signed, unsigned);
    await check(`${left} == ${right}`, equal);
    await check(`${right} != ${left}`, !equal);
  }
  // Both read the same high word as unsigned. No signed bound applies.
  await numbers([-1n], [uintMax]);
  await check(`${read(a, "uint256[]")} == ${right}`, true);
  await numbers([3n, 5n], [3n, 5n]);
  await check(`[1 ${read(a, "int8[]")}] == [1 ${read(b, "uint16[]")}]`, true);
  // A validated uint16 cannot have its top bit set in a 256-bit word.
  const size = async (type: string) => {
    const { operand } = await compileExpression(
      `@bool!(${left} == ${read(b, type)})`,
    );
    if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
    return encodeResolve(operand.param).length;
  };
  expect(await size("uint16[]")).toBe(await size("int16[]"));
  await check(`@lang:sort!(${left}) == ${right}`, true);
  await check(`@lang:reverse!(${right}) != @lang:sort!(${right})`, true);
  const checkSingleRead = async (comparison: string) => {
    const calls = await traceCalls(comparison);
    for (const address of [a, b]) expect(calls(address), comparison).toBe(1);
  };
  await checkSingleRead(`@lang:reverse!(${right}) != ${left}`);
  await checkSingleRead(`@lang:sort!(${right}) == ${left}`);
  await check(
    `@lang:zip!(${right} ${right}) == @lang:zip!(${right} ${right})`,
    true,
  );
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "uint8[2]" }], [[3, 5]]),
  );
  await check(`${read(a, "uint8[2]")} == ${right}`, true);
  await expect(assertion(`${read(a, "bool[2]")} == ${right}`)).rejects.toThrow(
    "array element types",
  );
  await expect(nested(`${left} < ${right}`)).rejects.toThrow("only support");

  await numbers([255n], []);
  const dirty = `${read(a, "int8[]")} != ${right}`;
  await expect(nested(dirty)).rejects.toThrow();
  await expect(client.call(await assertion(dirty))).rejects.toThrow();
  await numbers([-1n], [uintMax]);
  await check(`${read(a, "int8[]")} == ${right}`, false);
  await check(`${read(a, "int8[]")} == ${read(b, "int256[]")}`, true);

  const matrix = `${read(a, "int256[][]")} == ${read(b, "uint256[][]")}`;
  const rows = (n: bigint) =>
    encodeAbiParameters([{ type: "uint256[][]" }], [[[3n], [], [n]]]);
  await installConstantMock(client, a, rows(5n));
  await installConstantMock(client, b, rows(5n));
  await check(matrix, true);
  await installConstantMock(client, a, rows(uintMax));
  await installConstantMock(client, b, rows(uintMax));
  await check(matrix, false);

  const words = `${read(a, "string[]")} == ${read(b, "string[]")}`;
  const strings = (s: string) =>
    encodeAbiParameters([{ type: "string[]" }], [["", s]]);
  await installConstantMock(client, a, strings("A"));
  await installConstantMock(client, b, strings("A"));
  await check(words, true);
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "string[2]" }], [["", "A"]]),
  );
  const pair = `${read(a, "string[2]")} == ${read(b, "string[]")}`;
  await check(pair, true);
  await checkSingleRead(pair);
  await installConstantMock(client, a, strings("A"));
  await installConstantMock(client, b, strings("a"));
  await check(words, false);
});

for (const { source, liveReads } of cases.runs) {
  if (!liveReads) continue;
  test(`shared live comparison: ${source}`, async () => {
    const client = await setup();
    for (const to of new Set(liveReads.map((r) => r.to))) {
      await installSelectorMock(
        client,
        getAddress(to),
        liveReads
          .filter((r) => r.to === to)
          .map((r) => ({ selector: r.data as Hex, data: r.result as Hex })),
      );
    }
    await comparisons(client).check(source.slice("assert [".length, -1), true);
  });
}

test("tuple results compare directly with lists, other tuples and multiple outputs", async () => {
  const client = await setup();
  const { check, traceCalls, nested, assertion } = comparisons(client);
  const a = getAddress("0x00000000000000000000000000000000000d0625");
  const b = getAddress("0x00000000000000000000000000000000000d0626");
  const components = [
    { type: "int8" },
    { type: "string" },
    { type: "uint256[]" },
  ] as const;
  const tuple = { type: "tuple", components } as const;
  const fields = [5, "ok", [1n, 2n]] as const;
  await installConstantMock(client, a, encodeAbiParameters([tuple], [fields]));
  await installConstantMock(client, b, encodeAbiParameters(components, fields));
  const single = `${a}::!{row()((int8,string,uint256[]))}`;
  const multiple = `${b}::!{row()(int8,string,uint256[])}`;
  const list = '[5 "ok" [1 2]]';
  await check(`${single} == ${list}`, true);
  await check(`${list} == ${multiple}`, true);
  await check(`${single} == ${multiple}`, true);
  await check(`${single} == [${UINT_FIVE} "ok" [1 2]]`, true);
  await check(`${single} != [5 "ok" [2 1]]`, true);
  await check(`${single} == [5 "ok"]`, false);
  expect((await traceCalls(`${single} == ${list}`))(a)).toBe(1);
  const both = await traceCalls(`${single} == ${multiple}`);
  expect(both(a)).toBe(1);
  expect(both(b)).toBe(1);
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ ...tuple, type: "tuple[]" }], [[fields]]),
  );
  await check(`${a}::!{rows()((int8,string,uint256[])[])} == [${list}]`, true);
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "int256" }, { type: "bool" }], [-1n, true]),
  );
  const pair = `${a}::!{pair()(int256,bool)}`;
  await check(`${pair} == ${a}::!{pair()(uint256,bool)}`, false);
  await check(`${pair} != [${uintMax} true]`, true);
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "int256" }, { type: "uint256" }], [-1n, 2n]),
  );
  for (const comparison of [`${pair} != [-1 true]`, `${pair} != []`]) {
    await expect(nested(comparison)).rejects.toThrow();
    await expect(client.call(await assertion(comparison))).rejects.toThrow();
  }
  await installConstantMock(
    client,
    b,
    encodeAbiParameters([{ type: "uint256[]" }], [[]]),
  );
  await installConstantMock(
    client,
    a,
    encodeAbiParameters([{ type: "uint256" }], [1n]),
  );
  await expect(
    nested(`${a}::!{pair()(uint256,uint256)} != ${b}::!{values()(uint256[])}`),
  ).rejects.toThrow();
});

test("long word lists with live elements read the array once and defer the list", async () => {
  const client = await setup();
  const { check, traceCalls, assertion, nested } = comparisons(client);
  const target = getAddress("0x00000000000000000000000000000000000d0622");
  const source = getAddress("0x00000000000000000000000000000000000d0623");
  const array = `${target}::!{values()(uint256[])}`;
  const entry = `${source}::!{v()(uint256)}`;
  const set = (values: bigint[]) =>
    installConstantMock(
      client,
      target,
      encodeAbiParameters([{ type: "uint256[]" }], [values]),
    );
  // Only the declared first word can occupy the second slot.
  await installConstantMock(
    client,
    source,
    encodeAbiParameters([{ type: "uint256[2]" }], [[5n, 99n]]),
  );
  await set([1n, 5n, 3n, 5n]);
  const list = `[1 ${entry} 3 ${UINT_FIVE}]`;
  await check(`${list} == ${array}`, true);
  await check(`${array} != [1 ${entry} 4 ${UINT_FIVE}]`, true);
  const calls = await traceCalls(`${array} == ${list}`);
  expect(calls(target)).toBe(1);
  expect(calls(source)).toBe(1);
  expect(calls(FIVE)).toBe(1);

  await set([1n, 5n, 3n]);
  const short = await traceCalls(`${array} == [1 ${entry} 3]`);
  expect(short(EXPRESSIONS_ADDRESS)).toBe(0);
  await installSelectorMock(client, source, []);
  await check(`${array} != ${list}`, true);
  const skipped = await traceCalls(`${array} != ${list}`);
  expect(skipped(target)).toBe(1);
  expect(skipped(source)).toBe(0);
  expect(skipped(FIVE)).toBe(0);

  await set([1n, 5n, 3n, 5n]);
  const failing = `${array} != ${list}`;
  await expect(nested(failing)).rejects.toThrow();
  await expect(client.call(await assertion(failing))).rejects.toThrow();
});

test("word list digests preserve signs, scales and ABI checks", async () => {
  const client = await setup();
  const { check, traceCalls, nested, assertion } = comparisons(client);
  const target = getAddress("0x00000000000000000000000000000000000d0624");
  const signed = `${target}::!{values()(int8[])}`;
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "int8[]" }], [[-1, 0, 3, 5]]),
  );
  const list = `[${MINUS_ONE} 0 3 5]`;
  const calls = await traceCalls(`${list} == ${signed}`);
  expect(calls(target)).toBe(1);
  await check(`${signed} == [${LARGEST} 0 3 5]`, false);
  await check(`${signed} == [${MINUS_ONE} 0 3 261]`, false);
  await expect(
    assertion(`${signed} == [${MINUS_ONE} 0 true 5]`),
  ).rejects.toThrow("cannot compare");

  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "uint256[]" }], [[255n, 0n, 3n, 5n]]),
  );
  await expect(nested(`${signed} != ${list}`)).rejects.toThrow();
  // The checked array must fail before even a length mismatch can pass.
  await expect(nested(`${signed} != [${MINUS_ONE} 0 3 5 6]`)).rejects.toThrow();
  await comparisons(client, "load math").check(
    `${target}::!{values()(uint256[])} == [255 0 3 @math:pow!(${UINT_FIVE} 1 10)]`,
    false,
  );
});

test("known nested lists and dynamic elements need one read per comparison", async () => {
  const client = await setup();
  const { check, traceCalls, assertion, nested } = comparisons(client);
  const target = getAddress("0x00000000000000000000000000000000000d0621");
  const once = async (type: string, data: `0x${string}`, list: string) => {
    await installConstantMock(client, target, data);
    const read = `${target}::!{values()(${type})}`;
    await check(`${list} == ${read}`, true);
    expect((await traceCalls(`${read} == ${list}`))(target), type).toBe(1);
    return read;
  };
  const numbers = await once(
    "int8[][]",
    encodeAbiParameters([{ type: "int8[][]" }], [[[-1, 5], [], [4]]]),
    "[[-1 5] [] [4]]",
  );
  await check(`${numbers} == [[255 5] [] [4]]`, false);
  await check(`${numbers} == [[${uintMax} 5] [] [4]]`, false);
  await check(`${numbers} == [[-1 ${UINT_FIVE}] [] [4]]`, true);
  await check(`${numbers} != [[-1] [5] [4]]`, true);
  const names = await once(
    "string[2][]",
    encodeAbiParameters(
      [{ type: "string[2][]" }],
      [
        [
          ["", "café"],
          ["a", "b"],
        ],
      ],
    ),
    '[["" "café"] ["a" "b"]]',
  );
  await check(`${names} != [["" "café"] ["a"]]`, true);
  const bytes = await once(
    "bytes[]",
    encodeAbiParameters([{ type: "bytes[]" }], [["0x01", "0xdeadbeef"]]),
    "[0x01 0xdeadbeef]",
  );
  await check(`${bytes} == [0x01 0xdeadbeef00]`, false);

  // An invalid int8 inside a nested array must fail even for inequality.
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "uint256[][]" }], [[[255n]]]),
  );
  const dirty = `${numbers} != [[1]]`;
  await expect(nested(dirty)).rejects.toThrow();
  await expect(client.call(await assertion(dirty))).rejects.toThrow();
});

test("live ABI arrays compare by length and by value at each depth", async () => {
  const client = await setup();
  const { check, assertion, nested } = comparisons(client);
  const target = getAddress("0x00000000000000000000000000000000000d0615");
  const array = `${target}::!{values()(int8[])}`;
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "int8[]" }], [[-1, 5]]),
  );
  await check(`${array} == [-1 5]`, true);
  await check(`[${MINUS_ONE} ${UINT_FIVE}] == ${array}`, true);
  await check(`${array} == [${uintMax} 5]`, false);
  await check(`${array} != [5 -1]`, true);
  await check(`${array} == [-1]`, false);
  await check(`[-1 5 6] != ${array}`, true);
  await check(`${array} != []`, true);
  await check(`${array} != @arr(0 2)`, true);
  await comparisons(client, "load lang").check(
    `@lang:sort!(${array}) == [-1 5]`,
    true,
  );
  const packed = encodeAbiParameters([{ type: "int8[2]" }], [[-1, 5]]);
  await comparisons(client, "load lang").check(
    `[@lang:sort!(${array})] == [${packed}]`,
    true,
  );
  const size = async (count: number) => {
    const { operand } = await compileExpression(
      `@bool!(${array} == @arr(0 ${count}))`,
    );
    if (!isRuntimeValue(operand)) throw new Error("expected a live operand");
    return encodeResolve(operand.param).length;
  };
  expect(await size(16)).toBe(await size(2));
  await check(`[1 ${array}] == [1 [-1 5]]`, true);
  await expect(assertion(`${array} == [0x01 5]`)).rejects.toThrow(
    "cannot compare",
  );
  await expect(nested(`${array} < [1 5]`)).rejects.toThrow("only support");

  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "int8[]" }], [[]]),
  );
  await check(`${array} == []`, true);
  await check(`${array} == [0]`, false);

  const matrix = `${target}::!{values()(int8[][])}`;
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "int8[][]" }], [[[-1, 5], []]]),
  );
  await check(`${matrix} == [[-1 5] []]`, true);
  await check(`${matrix} != [[-1 5] [0]]`, true);
  await check(`${matrix} != [-1 5]`, true);

  const fixed = `${target}::!{values()(int8[2])}`;
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "int8[2]" }], [[-1, 5]]),
  );
  await check(`${fixed} == [-1 5]`, true);
  await check(`${fixed} != [-1 5 6]`, true);
  const names = `${target}::!{names()(string[])}`;
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "string[]" }], [["A", "B"]]),
  );
  await check(`${names} == ["A" "B"]`, true);
  await check(`${names} != ["A" "b"]`, true);
  const pair = `${target}::!{names()(string[2])}`;
  const valid = encodeAbiParameters([{ type: "string[2]" }], [["A", "B"]]);
  await installConstantMock(client, target, valid);
  await check(`${pair} == ["A" "B"]`, true);
  // The head is invalid, even though its tail contains the expected pair.
  await installConstantMock(
    client,
    target,
    `0x${"f".repeat(64)}${valid.slice(66)}`,
  );
  await expect(nested(`${pair} == ["A" "B"]`)).rejects.toThrow();

  // Invalid sign extension cannot turn into a passing inequality.
  await installConstantMock(
    client,
    target,
    encodeAbiParameters([{ type: "uint256[]" }], [[255n]]),
  );
  for (const list of ["[0]", "[]"]) {
    await expect(nested(`${array} != ${list}`)).rejects.toThrow();
    await expect(
      client.call(await assertion(`${array} != ${list}`)),
    ).rejects.toThrow();
  }
});
