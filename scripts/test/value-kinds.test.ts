import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { moduleEntries } from "@evmcrispr/modules";
import { BindingsSpace, Num } from "@evmcrispr/sdk";
import { concatHex, custom, keccak256, toHex } from "viem";
import { toCompilation } from "../../modules/contracts/src/utils/compilation";
import { helpers as noir } from "../../modules/noir/src/_generated";

const { registry } = createEvml().use(...moduleEntries);
const account = "0x1111111111111111111111111111111111111111";
const word = (n: number) => toHex(n, { size: 32 });

async function run(mod: string, script: string, chainId = 1) {
  const interpreter = new Interpreter(registry, {
    account,
    chainId,
    transports: {
      [chainId]: custom({
        async request({ method }) {
          if (method === "eth_chainId") return toHex(chainId);
          if (method === "eth_call") return word(0);
          if (method === "eth_getBlockByNumber")
            return { number: "0x10", hash: word(1), timestamp: "0x65000000" };
          throw new Error(method);
        },
      }),
    },
  });
  await interpreter.interpret(`${mod ? `load ${mod}` : ""}
set $b @abi.encodePacked("uint160" 1)
set $t @str(0x01)
${script}`);
  return interpreter.getBinding("$result", BindingsSpace.USER);
}

for (const [mod, script, reason] of [
  ["aragonos", "aragonos:connect $b (\nprint hello\n)", /string or address/],
  ["aragonosx", "aragonosx:connect $b (\nprint hello\n)", /string or address/],
  [
    "safe",
    'safe:propose-offline @me "0xabc" --nonce 1 => [$p]',
    /messages have no nonce/,
  ],
  ["ens", 'ens:renew "0xabc" 1y', /0xabc.eth cannot be renewed/],
  ["ens", 'ens:renew ["0xabc"] 1y', /0xabc.eth cannot be renewed/],
  ["contracts", 'assert [@contracts:codeAt!($t) == "0x"]', /address/i],
  [
    "contracts",
    'assert [@contracts:codeAt!(@me::!{b()(bytes20)}) == "0x"]',
    /address/i,
  ],
  ["ens", 'assert [@ens:name!($b) == "a"]', /address/i],
  [
    "crypto",
    "assert @crypto:merkle.verify!($t $t @me::!{p()(bytes32[])})",
    /root.*bytes32/,
  ],
  [
    "crypto",
    "assert @crypto:merkle.verify!(1 $t @me::!{p()(bytes32[])})",
    /leaf.*bytes32/,
  ],
  ["proxies", "assert [@proxies:predictClone!($b 1) == @me]", /address/i],
  ["proxies", "assert [@proxies:predictClone!(@me $t) == @me]", /bytes32/],
  ["", "assert @sigValid!($b hello 0x1234)", /address/i],
] as const) {
  it(`validates kinds in ${script}`, async () => {
    await expect(run(mod, script)).rejects.toThrow(reason);
  });
}

it("reads a hex-looking JSON key as text", async () => {
  expect(
    await run("http", `set $result @http:json('{"0x1":3}' "0x1")`),
  ).toEqual(Num(3));
});
it("left-pads a 20-byte mapping key like other short keys", async () => {
  expect(
    await run("contracts", "set $result @contracts:slot.mapping(1 $b)"),
  ).toEqual(keccak256(concatHex([word(1), word(1)])));
});
for (const size of [19, 20, 21]) {
  it(`accepts ${size}-byte field inputs`, async () => {
    expect(
      await run(
        "circom",
        `set $result @circom:field(@abi.encodePacked("uint${size * 8}" 1))`,
      ),
    ).toEqual(Num(1));
  });
  it(`accepts ${size}-byte calldata in proposals`, async () => {
    await run(
      "governor",
      `set $result @governor:proposalId(@me [@me] [0] [@abi.encodePacked("uint${size * 8}" 1)] hello)`,
    );
  });
}
it("declares binary verification keys on both sides", () => {
  expect(noir.vkey.returnType).toBe("bytes");
  expect(noir.verify.argDefs[1].type).toBe("bytes");
});

for (const [mod, script, reason] of [
  ["math", "assert [@math:log2!(@me::!{f()(bool)}) == 1]", /unsigned/],
  ["math", "assert [@math:pow!(true 2) == 1]", /unsigned/],
  ["math", "assert [@math:pow!(1 2 $t) == 1]", /unsigned/],
  ["math", "assert [@math:min!($t 2) == 1]", /numeric/],
  ["math", "assert [@math:max!($t 2) == 1]", /numeric/],
  ["math", "assert [@math:absDiff!($t 2) == 1]", /numeric/],
  ["lang", "assert [@lang:bytes.not!(true) == 0x01]", /expects.*bytes/],
  ["safe", "assert [@safe:modules!(@me $t) == []]", /pageSize.*number/],
  [
    "contracts",
    "assert [@contracts:slot.array!($t 1) == 0x01]",
    /base slot.*bytes32/,
  ],
  [
    "contracts",
    "assert [@contracts:slot.mapping!($t 1) == 0x01]",
    /base slot.*bytes32/,
  ],
] as const) {
  it(`enforces declared inputs in ${script}`, async () => {
    await expect(run(mod, script)).rejects.toThrow(reason);
  });
}

it("accepts decimal text for a declared numeric argument", async () => {
  await run("math", 'assert [@math:log2!("16") == 4]');
});
it("refuses hex-looking text for a numeric reducer seed", async () => {
  await expect(
    run("lang", "assert [@lang:reduce!(@me::!{f()(uint256[])} add $t) == 1]"),
  ).rejects.toThrow(/initial.*integer/);
});

it("passes captured bytes32 roles into AccessControl commands", async () => {
  await run(
    "acl",
    `batch !(
exec @me "role() returns (bytes32)" -> [$role]
acl:grant $role on @me to @me
acl:revoke $role on @me from @me
acl:renounce $role on @me
)`,
  );
});

it("recognizes both sort directions when a helper or text is accepted", async () => {
  await run(
    "lang",
    "assert [@lang:sort([2 1] asc) == [1 2]]\nassert [@lang:sort([1 2] desc) == [2 1]]",
  );
});

it("matches record keys by kind and value", async () => {
  await run(
    "lang",
    `assert [@lang:lookup([[0x01 foo] [@str(0x01) bar]] @str(0x01)) == bar]
assert [@lang:lookup([[0xAbCD foo]] 0xabcd) == foo]
assert [@lang:lookup([[1 foo] [@str(1) bar]] @str(1)) == bar]`,
  );
});
it("refuses a role digest explicitly converted to text", async () => {
  await expect(
    run("acl", "acl:grant @str(@hash(foo)) on @me to @me"),
  ).rejects.toThrow(/invalid role/);
});

for (const recipient of ["$b", "@str(@me)"]) {
  it(`rejects ${recipient} as a token recipient before encoding`, async () => {
    await expect(
      run("token", `token:disperse @me [${recipient}] 1`),
    ).rejects.toThrow(/must contain addresses/);
  });
}
it("rejects a live bytes20 recipient before creating a transfer", async () => {
  await expect(
    run(
      "token",
      `batch !(
exec @me "f() returns (bytes20)" -> [$item]
token:disperse @me [$item] 1
)`,
    ),
  ).rejects.toThrow(/must contain addresses/);
});

it("validates fixed rest arguments alongside live ones", async () => {
  await expect(
    run(
      "giveth",
      `batch !(
exec @me "owner() returns (address)" -> [$a]
giveth:unlock 1 $a @str(@me)
)`,
      100,
    ),
  ).rejects.toThrow(/valid address/);
});
it("encodes fixed constructor inputs with live creation code", async () => {
  await run(
    "contracts",
    `batch !(
contracts:deploy @me::!{initCode()(bytes)} --create3 1 --constructor "constructor(address,bytes)" --constructor-args [@me 0x1234] => [$result]
)`,
  );
});
it("checks bytecode inside a compilation before deploying it", async () => {
  await expect(
    run(
      "contracts",
      "contracts:deploy [@str(0x6000) hello name compiler] --create2 1 => [$result]",
    ),
  ).rejects.toThrow(/bytecode/);
});

it("preserves 20-byte creation code as bytes", () => {
  expect(
    toCompilation({
      bytecode: account,
      standardJson: "{}",
      qualifiedName: "demo",
      compilerLongVersion: "0.8.30",
      abi: [],
    })[0],
  ).toMatchObject({ kind: "Bytes", value: account });
});
