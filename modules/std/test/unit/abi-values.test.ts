import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { BindingsSpace, isSmartBatchAction, Num } from "@evmcrispr/sdk";
import {
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  parseAbi,
} from "viem";

const { registry } = createEvml();
const one = "0x0000000000000000000000000000000000000001";
const text = (value: string) =>
  `@abi.decode("string" @abi.encode("string" "${value}") [$])`;
const bytes = (type: string) =>
  `@abi.decode("${type}" @abi.encode("${type}" ${one}) [$])`;

async function run(
  script: string,
  reply = encodeAbiParameters([{ type: "bytes20" }], [one]),
) {
  const output: string[] = [];
  const transports = {
    1: custom({
      async request({ method }) {
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_getBlockByNumber")
          return {
            number: "0x10",
            hash: `0x${"ab".repeat(32)}`,
            timestamp: "0x65000000",
          };
        if (method === "eth_call") return reply;
        throw new Error(`Unexpected method ${method}`);
      },
    }),
  };
  await new Interpreter(registry, {
    account: one,
    transports,
    onOutput: (line) => output.push(line),
  }).interpret(script);
  return output;
}

describe("ABI strings and bytes keep their types", () => {
  it("exposes primitive strings to hosts, including nested values", async () => {
    const interpreter = new Interpreter(registry, { account: one });
    await interpreter.interpret(
      `set $row [name:${text("0x01")} id:${bytes("bytes20")}]`,
    );
    expect(interpreter.getBinding("$row", BindingsSpace.USER)).toEqual([
      ["name", "0x01"],
      ["id", one],
    ]);
  });
  it("matches the Solidity ABI words for an address, fixed bytes and UTF-8 text", async () => {
    const fixed = one + "00".repeat(12);
    const address = `0x${"00".repeat(31)}01`;
    expect(
      await run(`print @abi.encode("address" ${one})
print @abi.encode("bytes20" ${bytes("bytes20")})
print @bytes(${text("0x01")})
print @bytes(${bytes("bytes20")})`),
    ).toEqual([address, fixed, "0x30783031", one]);
    await expect(run('print @abi.encode("bytes" "0x1")')).rejects.toThrow(
      "must be bytes",
    );
  });
  it("rejects a bytes20 as a target or address argument before asking the RPC", async () => {
    const prefix = `set $x ${bytes("bytes20")}\n`;
    for (const expression of [
      `$x::{n()(bytes20)}`,
      `${one}::{n(address)(bytes20) $x}`,
      `@get(${one} "n(address)(bytes20)" $x)`,
    ]) {
      await expect(run(`${prefix}print ${expression}`)).rejects.toThrow(
        /address/,
      );
    }
  });
  it("compares decoded text case-sensitively, including repeated reads", async () => {
    expect(
      await run(`set $a ${text("0xAA")}
print @bool($a == ${text("0xaa")})
print @bool($a == ${text("0xAA")})
print $a`),
    ).toEqual(["false", "true", "0xAA"]);
  });
  it("distinguishes text from hexadecimal literals, which need whole bytes", async () => {
    expect(await run("print @bool(0x01 == 1)")).toEqual(["true"]);
    for (const comparison of [
      `${text("0x01")} == 1`,
      `${text("0x01")} == "0x01"`,
      '"0x1" == 1',
      '"0x01" == 1',
    ]) {
      await expect(run(`print @bool(${comparison})`)).rejects.toThrow(
        "cannot compare",
      );
    }
  });
  for (const type of ["bytes", "bytes20"]) {
    it(`keeps ${type} distinct from an address after selection and assignment`, async () => {
      expect(
        await run(`set $x ${bytes(type)}
print @bool(@num(@ifElse(true ? $x : 0)) == 1)
print @abi.encodePacked("bytes20" $x)`),
      ).toEqual(["true", one]);
      await expect(
        run(`print @bool(${bytes(type)} == ${one})`),
      ).rejects.toThrow("cannot compare");
    });
  }
  it("preserves bytes20 on both kinds of contract reads", async () => {
    for (const read of [
      `${one}::{n()(bytes20)}`,
      `@get(${one} "n()(bytes20)")`,
    ]) {
      await expect(run(`set $x ${read}\nprint @bool($x == 1)`)).rejects.toThrow(
        "cannot compare",
      );
      expect(await run(`set $x ${read}\nprint @bool(@num($x) == 1)`)).toEqual([
        "true",
      ]);
    }
  });
  it("validates the original kind before passing a primitive to the ABI encoder", async () => {
    for (const encode of ["abi.encode", "abi.encodePacked"]) {
      await expect(
        run(`print @${encode}("bytes" ${text("0x01")})`),
      ).rejects.toThrow("must be bytes");
      await expect(
        run(`print @${encode}("address" ${bytes("bytes20")})`),
      ).rejects.toThrow("must be an address");
    }
    expect(
      await run(`print @abi.encodePacked("string" ${text("0x01")})`),
    ).toEqual(["0x30783031"]);
  });
  it("keeps a folded bytes result from becoming an address on smart assignment", async () => {
    await expect(
      run(`batch !(
 set $x! @abi.encodePacked!("uint160" 1)
 exec ${one} "f(address)" $x!
)`),
    ).rejects.toThrow(/address/);
  });
});

it("hashes by ABI kind, including folded text and byte values", async () => {
  const script = `set $t ${text("0x01")}
set $b ${bytes("bytes20")}
assert [@hash($t) == @hash(@str(0x01))]
assert [@hash($t) != @hash(0x01)]
assert [@hash($b) == @hash(${one})]
assert [@hash!($t) == @hash($t)]
assert [@hash!($b) == @hash($b)]
assert [@hash!(@hash!(0x01)) == @hash(@hash(0x01))]`;
  expect(await run(script)).toEqual([]);
});

it("refuses half a byte at the ABI boundary", async () => {
  await expect(run('print @abi.encode("bytes" @bytes(1))')).rejects.toThrow(
    "whole bytes",
  );
});

describe("structural comparisons", () => {
  it("checks nested lists without an on-chain read", async () => {
    expect(
      await run(`assert [[1 [2 3]] == [1 [2 3]]]
set $xs [1 [2 3]]
assert [$xs != [1 [3 2]]]
assert [$xs != [1 [2]]]
assert [$xs != [[1 2] 3]]
assert [0x01 == 1]
assert [[] == []]
assert [[x:1 y:[2 3]] == [x:1 y:[2 3]]]
set $five @abi.decode("int8" @abi.encode("int8" 5) [$])
assert [$five == 5]
assert [[3 $five] == [3 5]]
print @bool($xs == [1 [2 3]])
print @bool([1 [2]] != [1 [2]])`),
    ).toEqual(["true", "false"]);
  });
  it("keeps the plain read guard inside nested lists", async () => {
    await expect(
      run(`assert [[1 [${one}::{v()(uint256)}]] == [1 [5]]]`),
    ).rejects.toThrow("build-time `::` call");
  });
  it("fails a local assertion with its message and checks leaf types", async () => {
    await expect(
      run(
        'assert [[1 [2]] == [1 [3]]] --because "both lists must be the same"',
      ),
    ).rejects.toThrow("both lists must be the same");
    await expect(run("assert [[1 [2]] != [1 [2]]]")).rejects.toThrow(/failed/i);
    await expect(run('assert [[1 ["2"]] == [1 [2]]]')).rejects.toThrow(
      "cannot compare",
    );
  });
});

it("keeps list elements typed as bytes even beside a live read", async () => {
  for (const sibling of ["1", `${one}::!{v()(uint256)}`]) {
    const comparison = `[0x05 ${sibling}] == [5 1]`;
    for (const expr of [`[${comparison}]`, `@bool!(${comparison})`])
      await expect(run(`assert ${expr}`)).rejects.toThrow(
        "cannot compare bytes",
      );
  }
});

it("stops a known list comparison at the first differing element", async () => {
  const comparison = '[1 2] != [3 "2"]';
  expect(
    await run(`assert ${comparison}
batch !(
  exec ${one} "f(bool)" @bool!(${comparison})
)`),
  ).toEqual([]);
});

it("checksums read targets independently of address equality", async () => {
  const mixed = "0xAbCdEf0000000000000000000000000000000000";
  expect(await run(`assert [${one}::!{who()(address)} == ${mixed}]`)).toEqual(
    [],
  );
  await expect(run(`assert [${mixed}::!{v()(uint256)} == 1]`)).rejects.toThrow(
    "read target must resolve to an address",
  );
});

it("preserves captured ABI arrays and tuples across a live fallback", async () => {
  for (const type of ["uint256[2]", "(uint256,uint256)"]) {
    await expect(
      run(`batch !(
  set $row! ${one}::!{values()(${type})}
  assert [@orElse!($row! $row!) == 0x1234]
)`),
    ).rejects.toThrow(
      type === "uint256[2]" ? "requires bytes operands" : "compare with a list",
    );
  }
});

it("does not encode a text wrapper as a pair of tuple fields", async () => {
  await expect(
    run('print @abi.encode("(string,string)" @str(0x01))'),
  ).rejects.toThrow("Expected a tuple");
});

it("keeps a named tuple in its outer return slot when selecting a call result", async () => {
  const reply = encodeAbiParameters(
    [{ type: "uint8" }, { type: "uint8" }],
    [1, 2],
  );
  const call = `${one}::{foo()((uint8 a,uint8 b))}`;
  expect(
    await run(
      `set $row ${call}[$]
assert [$row == @abi.decode("(uint8 a,uint8 b)" ${reply} [$])]
print ${call}[[_ $]]`,
      reply,
    ),
  ).toEqual(["2"]);
});

it("never guesses padding when comparing live bytes with an odd hex digit", async () => {
  for (const test of [
    `${one}::!{f()(bytes)} == @bytes(2)`,
    `@bool!(${one}::!{f()(bytes)} == @bytes(2))`,
  ])
    await expect(run(`assert ${test}`)).rejects.toThrow(/whole bytes/);
});

it("keeps every record pair when assigning in a smart block", async () => {
  const interpreter = new Interpreter(registry, { account: one });
  await interpreter.interpret("batch !(\n set $r [x:1 x:2]\n)");
  expect(interpreter.getBinding("$r", BindingsSpace.USER)).toEqual([
    ["x", Num(1)],
    ["x", Num(2)],
  ]);
});

it("orders named tuple literals and bindings by the ABI in the smart plan and calldata", async () => {
  const fields = [{ type: "uint256" }, { type: "uint256" }] as const;
  const data = encodeAbiParameters(fields, [1n, 2n]);
  for (const arg of ["$t", "[a:1 b:2]"]) {
    const [action] = await new Interpreter(registry, {
      account: one,
    }).interpret(`set [$t] @abi.decode("(uint256 a,uint256 b)" ${data})
batch !(
 exec ${one} "foo((uint256 b,uint256 a),uint256)" ${arg} ${one}::!{read()(uint256)}
)`);
    if (!isSmartBatchAction(action)) throw new Error("expected a smart batch");
    const [step] = action.plan.steps;
    if (step.kind !== "composable") throw new Error("expected a typed call");
    expect(step.execution.inputParams[2].paramData).toBe(
      encodeAbiParameters(fields, [2n, 1n]),
    );
    expect(step.call?.args[0]).toEqual([2n, 1n]);
  }
});

it("requires actual booleans in packed scalars and arrays on both faces", async () => {
  for (const args of ['"bool" 2', '"bool" "1"', '"bool[]" [true 0]']) {
    await expect(run(`print @abi.encodePacked(${args})`)).rejects.toThrow(
      /boolean/,
    );
    await expect(
      run(`assert [@abi.encodePacked!(${args}) == 0x02]`),
    ).rejects.toThrow(/boolean/);
  }
  expect(await run('print @abi.encodePacked("bool,bool" false true)')).toEqual([
    "0x0001",
  ]);
});

it("compares operator-like text from literals, variables and decoded values", async () => {
  expect(
    await run(`set $a "a>b"
print @bool($a == "a>b")
print @bool(${text("a==b")} != "a>b")
print @ifElse("x<y" == "x<y" ? yes : no)`),
  ).toEqual(["true", "true", "yes"]);
});

describe("rendering calldata with a local ABI", () => {
  const abi = parseAbi(["function pay(address,uint256)"]);
  const data = encodeFunctionData({
    abi,
    functionName: "pay",
    args: [one, 123n],
  });
  const decode = (calldata: string, schema: readonly unknown[] = abi) =>
    `@abi.decodeCall(${one} ${calldata} ${JSON.stringify(JSON.stringify(schema))})`;

  it("keeps literal addresses when ENS is disabled", async () => {
    expect(await run(`set [_ _ [$who _]] ${decode(data)}\nprint $who`)).toEqual(
      [one],
    );
  });

  it("accepts uppercase selector digits", async () => {
    const upper = `0x${data.slice(2).toUpperCase()}`;
    expect(await run(`set [_ $sig _] ${decode(upper)}\nprint $sig`)).toEqual([
      "pay(address,uint256)",
    ]);
  });

  it("compacts signed and unsigned integers decoded as JS numbers", async () => {
    const schema = parseAbi(["function amounts(uint32,int40)"]);
    const calldata = encodeFunctionData({
      abi: schema,
      functionName: "amounts",
      args: [1_234_000_000, -2_000_000_000],
    });
    expect(
      await run(
        `set [_ _ [$x $y]] ${decode(calldata, schema)}\nprint $x\nprint $y`,
      ),
    ).toEqual(["1.234e9", "-2e9"]);
  });

  it("escapes quotes and line breaks in rendered EVML strings", async () => {
    const schema = parseAbi(["function label(string)"]);
    const value = 'say "hi"\nC:\\path';
    const calldata = encodeFunctionData({
      abi: schema,
      functionName: "label",
      args: [value],
    });
    const [literal] = await run(
      `set [_ _ [$s]] ${decode(calldata, schema)}\nprint $s`,
    );
    expect(await run(`print ${literal}`)).toEqual([value]);
  });

  it("keeps nested twenty-byte payloads distinct from addresses", async () => {
    const schema = parseAbi(["function store((bytes20,bytes)[])"]);
    const calldata = encodeFunctionData({
      abi: schema,
      functionName: "store",
      args: [[[one, one]]],
    });
    const script = `set [_ _ [[[$x $y]]]] ${decode(calldata, schema)}`;
    for (const arg of ["$x", "$y"]) {
      await expect(
        run(`${script}\nprint @abi.encode("address" ${arg})`),
      ).rejects.toThrow("must be an address");
    }
  });
});
