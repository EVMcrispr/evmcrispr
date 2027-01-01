import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { BindingsSpace, Num } from "@evmcrispr/sdk";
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
assert @lang:includes($rows [1 [2 5]]) == true
assert @lang:unique($rows) == [[1 [2 5]] [[1 2] 5]]`);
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
assert @orElse!(@str.split!(${account}::!{s()(string)} " ") ${account}::!{b()(bytes)}) == 0x1234`),
  ).rejects.toThrow("same collection type");
});

it("hashes hex-looking split segments as text through both result forms", async () => {
  const { registry } = createEvml().use(Lang);
  await new Interpreter(registry, {
    account: "0x1111111111111111111111111111111111111111",
  }).interpret(`load lang
set $parts @lang:str.split("0xAA,0xaa" ",")
assert @lang:len(@lang:unique($parts)) == 2
assert @hash(@lang:at($parts 0)) == @hash(@str(0xAA))
assert @hash(@lang:str.split("0xAA,0xaa" "," 1)) == @hash(@str(0xaa))`);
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
