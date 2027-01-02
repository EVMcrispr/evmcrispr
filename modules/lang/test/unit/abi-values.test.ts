import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { BindingsSpace, defineHelper, Num } from "@evmcrispr/sdk";
import { encodeAbiParameters, parseAbiParameters } from "viem";
import Lang from "../../src";

it("keeps the original kinds through callbacks, a record and set membership", async () => {
  const { registry } = createEvml().use(Lang);
  const output: string[] = [];
  await new Interpreter(registry, {
    account: "0x1111111111111111111111111111111111111111",
    onOutput: (s) => output.push(s),
  }).interpret(`load lang
def @keep "$x: any -> any" $x
set $a @abi.decode("string" @abi.encode("string" "0xAA") [$])
set $b @abi.decode("string" @abi.encode("string" "0xaa") [$])
set $values @lang:map([$a $b 0xaa 0xAA] @keep)
set [[$key $items]] [values:$values]
print @lang:len(@lang:unique($items))
print @bool(@lang:at($items 0) == $b)`);
  expect(output).toEqual(["3", "false"]);
});

const source = "0x1111111111111111111111111111111111111111";
async function countEvaluations(script: string) {
  const evm = new Interpreter(createEvml().use(Lang).registry, {
    account: source,
  });
  let calls = 0;
  evm.getModule("std")!.helpers.next = defineHelper({
    name: "next",
    description: "Next item identifier",
    returnType: "number",
    args: [],
    async run() {
      return Num(++calls);
    },
  });
  await evm.interpret(`load lang\n${script}`);
  return calls;
}

it("uses the first and only evaluation of a collection in a smart call", async () => {
  const calls = await countEvaluations(`
batch !(
  exec ${source} "take(uint256[])" @lang:reverse!([@next() 2])
)`);
  expect(calls).toBe(1);
});

const sum = 'def @plus! "$a!: number $x!: number -> number" @calc!($a! + $x!)';
const predicate = 'def @big! "$x!: number -> bool" @bool!($x! > @next())';
for (const [expression, definition = ""] of [
  ["@lang:at!(@lang:reverse!([@next() 2]) 0) == 2"],
  [`@lang:at!(${source}::!{items(uint256)(uint256[][]) @next()} 0) == [1]`],
  [`${source}::!{total(uint256[])(uint256) @lang:reverse!([@next() 2])} == 3`],
  ["@lang:reduce!([@next() 2] add 0) == 3"],
  ["@lang:reduce!([1 2] @plus! @next()) == 4", sum],
  [
    `@lang:reduce!([1 2] @plus! ${source}::!{seed(uint256)(uint256) @next()}) == 4`,
    sum,
  ],
  ["@lang:reduce!([1 2] @plus! @calc!(@next() + 1)) == 5", sum],
  [
    "@lang:len!(@lang:map!([0x1234] @read!)) == 1",
    `def @read! "$x!: bytes -> uint8" ${source}::!{lookup(bytes,uint256)(uint8) $x! @next()}`,
  ],
  [
    "@lang:len!(@lang:map!([0x1234] @pair!)) == 1",
    `def @pair! "$x!: bytes -> bytes" ${source}::!{pair(bytes,bytes,uint256)(bytes) $x! $x! @next()}`,
  ],
  [
    "@lang:len!(@lang:map!([1 2] @read!)) == 2",
    `def @read! "$x!: number -> number" ${source}::!{lookup(uint256,uint256)(uint256) $x! @next()}`,
  ],
  [
    "@lang:len!(@lang:map!([1 2] @more!)) == 2",
    'def @more! "$x!: number -> number" @calc!($x! + @next())',
  ],
  ["@lang:count!([1 2] @big!) == 1", predicate],
  ["@lang:len!(@lang:filter!([1 2] @big!)) == 1", predicate],
  ["@lang:any!([1 2] @big!)", predicate],
  ["@lang:all!([1 2] @big!)", predicate],
]) {
  it(`evaluates the build-time argument once in ${expression}`, async () => {
    const calls = await countEvaluations(`${definition}\nassert ${expression}`);
    expect(calls).toBe(1);
  });
}

for (const [expression, diagnostic] of [
  [
    `${source}::!{total(address[])(uint256) @lang:reverse!([1 2])} == 3`,
    "expected address[]",
  ],
  ["@bool!(1)", "must be a boolean"],
  ["@calc!(1 // 0) == 1", "Division by zero"],
  [
    `@abi.decode("bytes20" @abi.encode("bytes20" ${source}) [$])::!{f()(uint256)} == 1`,
    "target must resolve to an address",
  ],
]) {
  it(`refuses an invalid live expression ${expression}`, async () => {
    const evm = new Interpreter(createEvml().use(Lang).registry, {
      account: source,
    });
    await expect(
      evm.interpret(`load lang\nassert ${expression}`),
    ).rejects.toThrow(diagnostic);
  });
}

it("requires a selection when a call returns two arrays", async () => {
  const evm = new Interpreter(createEvml().use(Lang).registry, {
    account: source,
  });
  const read = `${source}::!{items()(uint256[],uint256[])}`;
  await expect(
    evm.interpret(`load lang
assert [@lang:at!(${read} 0) == 1]`),
  ).rejects.toThrow("lens");
});

for (const [call, expected] of [
  ["byteLen(bytes)(uint256) $x! 7", "byteLen expects 1 argument(s), got 2"],
  ["charset(bytes,uint256)(bool) $x!", "charset expects 2 argument(s), got 1"],
  ["split(bytes)(uint256,uint256) $x!", "must return one ABI value"],
]) {
  it(`checks all argument slots in a direct callback for ${call}`, async () => {
    const evm = new Interpreter(createEvml().use(Lang).registry, {
      account: source,
    });
    await expect(
      evm.interpret(`load lang
def @read! "$x!: bytes -> any" ${source}::!{${call}}
assert [@lang:len!(@lang:map!([0x1234] @read!)) == 1]`),
    ).rejects.toThrow(expected);
  });
}

for (const [signature, call] of [
  ["$x!: number -> number", "byteLen(bytes)(uint256) $x!"],
  ["$x!: bytes -> number", "valid(bytes)(bool) $x!"],
]) {
  it(`checks the declared number in a direct callback for ${call}`, async () => {
    const evm = new Interpreter(createEvml().use(Lang).registry, {
      account: source,
    });
    await expect(
      evm.interpret(`load lang
def @read! "${signature}" ${source}::!{${call}}
assert [@lang:len!(@lang:map!([0x1234] @read!)) == 1]`),
    ).rejects.toThrow("number");
  });
}

for (const [definition, callback, reason] of [
  ["", "42", "must be a named definition"],
  ["", "@unknown!", "needs a named definition"],
  [
    `def @read! "$x!: string -> uint256" ${source}::!{lookup(bytes)(uint256) $x!}`,
    "@read!",
    "annotation for $x does not match bytes",
  ],
]) {
  it(`refuses an invalid live map callback with a useful reason (${reason})`, async () => {
    const evm = new Interpreter(createEvml().use(Lang).registry, {
      account: source,
    });
    await expect(
      evm.interpret(`load lang
${definition}
assert [@lang:len!(@lang:map!([0x1234] ${callback})) == 1]`),
    ).rejects.toThrow(reason);
  });
}

it("refuses an empty delimiter for plain and live string splits", async () => {
  for (const script of [
    'print @lang:str.split("abc" "")',
    `assert [@lang:len!(@lang:str.split!(${source}::!{name()(string)} "")) == 1]`,
  ]) {
    const evm = new Interpreter(createEvml().use(Lang).registry, {
      account: source,
    });
    await expect(evm.interpret(`load lang\n${script}`)).rejects.toThrow(
      /delimiter must be (a )?non-empty/,
    );
  }
});

it("checks a direct callback's parameter type before optimizing a word map", async () => {
  const evm = new Interpreter(createEvml().use(Lang).registry, {
    account: source,
  });
  await expect(
    evm.interpret(`load lang
def @read! "$x!: uint256 -> uint256" ${source}::!{lookup(int256)(uint256) $x!}
assert [@lang:len!(@lang:map!([1 2] @read!)) == 2]`),
  ).rejects.toThrow("must have ABI type uint256");
});

it("accepts known ABI text and bytes in compiled joins", async () => {
  const { registry } = createEvml().use(Lang);
  const account = "0x1111111111111111111111111111111111111111";
  for (const expression of [
    '@lang:str.concat!($s "a")',
    '@lang:str.join!([$s "a"] ",")',
    "@lang:bytes.concat!($b 0xaa)",
  ]) {
    const type = expression.includes("bytes") ? "bytes" : "string";
    const actions = await new Interpreter(registry, {
      account,
    }).interpret(`load lang
set [$s $b] @abi.decode("string,bytes20" @abi.encode("string,bytes20" "0x01" ${account}))
batch !(
 exec ${account} "f(${type})" ${expression}
)`);
    expect(actions).toHaveLength(1);
  }
});

it("uses the same nested equality in includes, unique and assert", async () => {
  const { registry } = createEvml().use(Lang);
  const actions = await new Interpreter(registry, {
    account: "0x1111111111111111111111111111111111111111",
  }).interpret(`load lang
set $five @abi.decode("int8" @abi.encode("int8" 5) [$])
set $rows [[1 [2 $five]] [[1 2] 5] [1 [2 5]]]
assert [@lang:includes($rows [1 [2 5]]) == true]
assert [@lang:unique($rows) == [[1 [2 5]] [[1 2] 5]]]`);
  expect(actions).toHaveLength(0);
});

it("keeps ABI lists out of bytes equality", async () => {
  const { registry } = createEvml().use(Lang);
  const account = "0x1111111111111111111111111111111111111111";
  const list = `@str.split!(${account}::!{name()(string)} " ")`;
  for (const expression of [
    `${list} == 0x1234`,
    `@ifElse!(${account}::!{ok()(bool)} ? ${list} : ${list}) == 0x1234`,
    `@orElse!(${list} ${list}) == 0x1234`,
    `@bool!(0x1234 != ${list})`,
  ]) {
    await expect(
      new Interpreter(registry, { account }).interpret(
        `load lang\nassert ${expression}`,
      ),
    ).rejects.toThrow("requires bytes operands");
  }
});

it("compares typed collections without mixing incompatible element types", async () => {
  const { registry } = createEvml().use(Lang);
  const run = (comparison: string) =>
    new Interpreter(registry, {
      account: "0x1111111111111111111111111111111111111111",
    }).interpret(`load lang\nassert ${comparison}`);
  expect(
    await run("@lang:reverse!([1 2]) == @lang:reverse!([1 2])"),
  ).toHaveLength(1);
  await expect(
    run("@lang:reverse!([1 2]) != @lang:reverse!([true false])"),
  ).rejects.toThrow("array element types");
});

it("cannot use a byte fallback to disguise a list", async () => {
  const { registry } = createEvml().use(Lang);
  const account = "0x1111111111111111111111111111111111111111";
  await expect(
    new Interpreter(registry, { account }).interpret(`load lang
assert [@orElse!(@str.split!(${account}::!{s()(string)} " ") ${account}::!{b()(bytes)}) == 0x1234]`),
  ).rejects.toThrow("same collection type");
});

it("hashes hex-looking split segments as text through both result forms", async () => {
  const { registry } = createEvml().use(Lang);
  await new Interpreter(registry, {
    account: "0x1111111111111111111111111111111111111111",
  }).interpret(`load lang
set $parts @lang:str.split("0xAA,0xaa" ",")
assert [@lang:len(@lang:unique($parts)) == 2]
assert [@hash(@lang:at($parts 0)) == @hash(@str(0xAA))]
assert [@hash(@lang:str.split("0xAA,0xaa" "," 1)) == @hash(@str(0xaa))]`);
});

it("preserves nested ABI fields across a callback, a binding and host projection", async () => {
  const { registry } = createEvml().use(Lang);
  const account = "0x1111111111111111111111111111111111111111";
  const interpreter = new Interpreter(registry, { account });
  const signature = "(string name,bytes20 id,uint8 count,uint256[] balances)";
  const raw = encodeAbiParameters(parseAbiParameters(signature), [
    { name: account, id: account, count: 7, balances: [8n] },
  ]);
  await interpreter.interpret(`load lang
def @keep "$x: any -> any" $x
set $row @abi.decode("${signature}" ${raw} [$])
set $result @lang:map([[$row]] @keep)`);
  const typed = interpreter.bindingsManager.getBindingValue(
    "$result",
    BindingsSpace.USER,
  );
  expect(typed).toEqual([
    [
      [
        { kind: "Text", value: account },
        { kind: "Bytes", value: account },
        Num(7),
        [Num(8)],
      ],
    ],
  ]);
  expect(interpreter.getBinding("$result", BindingsSpace.USER)).toEqual([
    [{ name: account, id: account, count: 7, balances: [8n] }],
  ]);
});

it("requires whole bytes for a live membership needle", async () => {
  const { registry } = createEvml().use(Lang);
  const account = "0x1111111111111111111111111111111111111111";
  await expect(
    new Interpreter(registry, { account }).interpret(`load lang
assert @lang:includes!(${account}::!{f()(bytes[])} @bytes(2))`),
  ).rejects.toThrow(/whole bytes/);
});

it("refuses a numeric live operand in a byte complement", async () => {
  const account = "0x1111111111111111111111111111111111111111";
  const evm = new Interpreter(createEvml().use(Lang).registry, {
    account,
    chainId: 1,
  });
  await expect(
    evm.interpret(`load lang
assert [@lang:bytes.not!(${account}::!{value()(uint256)}) == 0x${"00".repeat(32)}]`),
  ).rejects.toThrow("expects a hex bytes value");
});

it("refuses a second collection instead of silently dropping it from a live sum", async () => {
  const account = "0x1111111111111111111111111111111111111111";
  const evm = new Interpreter(createEvml().use(Lang).registry, {
    account,
    chainId: 1,
  });
  const read = `${account}::!{values()(uint256[])}`;
  await expect(
    evm.interpret(`load lang
assert [@lang:sum!(${read} ${read}) == 0]`),
  ).rejects.toThrow("Expected 1 argument, but got 2");
});
