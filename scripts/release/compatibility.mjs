// Copy into each independent npm consumer, then run node compatibility.mjs [new-output.json].
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createEvml, Interpreter } from "@evmcrispr/core";
import lang from "@evmcrispr/module-lang";
import token from "@evmcrispr/module-token";
import { custom, encodeFunctionData, padHex, parseAbi, toHex } from "viem";

const registry = createEvml().use(lang).use(token).registry;
const account = "0x1111111111111111111111111111111111111111";
const contract = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const read = "0x4444444444444444444444444444444444444444";
const writer = "0x5555555555555555555555555555555555555555";
// Use only the node this process launches. Never accept a supplied RPC endpoint.
const node = spawn(
  "anvil",
  ["--port", "0", "--host", "127.0.0.1", "--chain-id", "31337"],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const timeout = setTimeout(() => node.kill(), 15000);
try {
  const lines = createInterface({ input: node.stdout });
  let endpoint;
  for await (const line of lines) {
    const match = /^Listening on (127\.0\.0\.1:\d+)$/.exec(line);
    if (match) {
      endpoint = `http://${match[1]}`;
      break;
    }
  }
  assert(endpoint, "Local Anvil did not start");
  clearTimeout(timeout);
  const rpc = async (method, params = []) => {
    const r = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const b = await r.json();
    if (b.error) throw Error(b.error.message);
    return b.result;
  };
  assert.equal(await rpc("eth_chainId"), "0x7a69");
  const transport = custom(
    {
      request: ({ method, params }) => {
        if (
          !/^eth_(call|chainId|blockNumber|getCode|getStorageAt|getBlockByNumber)$/.test(
            method,
          )
        )
          throw Error(method);
        return rpc(method, params);
      },
    },
    { retryCount: 0 },
  );
  await rpc("anvil_setCode", [read, "0x60005460005260206000f3"]);
  await rpc("anvil_setCode", [writer, "0x60043560005500"]);
  await rpc("anvil_setBalance", [account, toHex(10n ** 20n)]);
  await rpc("anvil_impersonateAccount", [account]);
  const encode = (sig, args, to = contract) => [
    to,
    encodeFunctionData({
      abi: parseAbi([`function ${sig}`]),
      functionName: sig.split("(")[0],
      args,
    }),
    "0",
  ];
  const results = [];
  async function check(name, source, expected) {
    const i = new Interpreter(registry, {
      account,
      chainId: 31337,
      transports: { 31337: transport },
    });
    const actions = await i.interpret(source);
    const got = actions.map((a) => [
      a.to?.toLowerCase(),
      a.data ?? "0x",
      String(a.value ?? 0n),
    ]);
    assert.deepEqual(got, expected, `${name} ${source}`);
    results.push({ name, source, got });
  }
  const amounts = [
    0n,
    1n,
    2n,
    15n,
    127n,
    128n,
    255n,
    256n,
    65535n,
    65536n,
    2n ** 53n - 1n,
    2n ** 53n,
    2n ** 64n - 1n,
    10n ** 18n,
    2n ** 128n,
    2n ** 256n - 1n,
  ];
  for (const n of amounts) {
    const bindings =
      "set $token " +
      contract +
      "\nset $who " +
      recipient +
      "\nset $n " +
      n +
      "\n";
    await check(
      "transfer",
      `load token\n${bindings}token:transfer $n $token to $who`,
      [encode("transfer(address,uint256)", [recipient, n])],
    );
    await check(
      "approve",
      `load token\n${bindings}token:approve $n $token for $who`,
      [encode("approve(address,uint256)", [recipient, n])],
    );
    await check(
      "transferFrom",
      "load token\n" +
        bindings +
        "token:transfer-from $n $token from @me to $who",
      [
        encode("transferFrom(address,address,uint256)", [
          account,
          recipient,
          n,
        ]),
      ],
    );
    await check(
      "array",
      `${bindings}exec $token "list(uint256[],bytes)" [$n 7] 0xabcd`,
      [encode("list(uint256[],bytes)", [[n, 7n], "0xabcd"])],
    );
    await check(
      "tuple",
      `${bindings}exec $token "pair((uint256,address))" [$n $who]`,
      [encode("pair((uint256,address))", [[n, recipient]])],
    );
    await check(
      "length",
      "load lang\n" +
        bindings +
        'exec $token "put(uint256)" @lang:len([$n $n $n])',
      [encode("put(uint256)", [3n])],
    );
    await check(
      "ordered",
      `${bindings}send $who --value 12\nexec $token "put(uint256)" $n`,
      [[recipient, "0x", "12"], encode("put(uint256)", [n])],
    );
    await rpc("anvil_setStorageAt", [read, padHex("0x00"), padHex(toHex(n))]);
    await check(
      "read-write",
      "set $n " +
        read +
        "::{read()(uint256)}\nexec " +
        writer +
        ' "put(uint256)" $n',
      [encode("put(uint256)", [n], writer)],
    );
    const [[to, data]] = results.at(-1).got;
    const hash = await rpc("eth_sendTransaction", [
      { from: account, to, data, gas: "0x186a0" },
    ]);
    assert.equal(
      (await rpc("eth_getTransactionReceipt", [hash])).status,
      "0x1",
    );
    assert.equal(
      BigInt(await rpc("eth_getStorageAt", [writer, "0x0", "latest"])),
      n,
    );
  }
  await rpc("anvil_stopImpersonatingAccount", [account]);
  if (process.argv[2])
    writeFileSync(process.argv[2], JSON.stringify(results, null, 2), {
      flag: "wx",
    });
  console.log(
    results.length,
    "scripts",
    results.flatMap((x) => x.got).length,
    "actions",
    amounts.length,
    "storage checks",
  );
} finally {
  clearTimeout(timeout);
  node.kill();
}
