import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import Contracts from "@evmcrispr/module-contracts";
import MathModule from "@evmcrispr/module-math";
import Sim from "@evmcrispr/module-sim";
import Token from "@evmcrispr/module-token";
import Vault from "@evmcrispr/module-vault";
import { encodeAction } from "@evmcrispr/sdk";
import { type SmartBatchAction, silentReport } from "@evmcrispr/sdk/host";
import {
  boundedRuntimeAmount,
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
  CORE_ADDRESS,
  constraint,
  constrainWord,
  encodeAssertParam,
  encodeResolve,
  type InputParam,
  parseAmount,
  rawParam,
  runtimeValue,
  type SmartBatchPlan,
  smartArithmetic,
  smartArrayLength,
  snapshotSmartValue,
  toWord,
} from "@evmcrispr/sdk/onchain";
import {
  type Constraint,
  checkSmartAccountReceipt,
  createSmartBatchState,
  defaultCompileCtx,
  encodeComposable,
  prepareSmartAccountSimulation,
  prepareSmartAccountTransaction,
  withSmartCompileContext,
} from "@evmcrispr/sdk/onchain/compiler";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  custom,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  maxUint256,
  type PublicClient,
  parseAbi,
} from "viem";
import {
  type ActionHandlerCtx,
  makeDefaultHandlers,
} from "../../../../packages/core/src/evml/execute";
import artifacts from "../../../../packages/test-utils/src/onchain/fixtures/erc8211.json";
import protocolArtifact from "../../../../packages/test-utils/src/onchain/fixtures/smart-protocol.json";
import {
  installAssertionsCore,
  installMockTarget,
  MOCK_TARGET_ADDRESS,
} from "../../../../packages/test-utils/src/onchain/install";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import {
  decodeCallScript,
  encodeSmartCallScript,
} from "../../../aragonos/src/utils/evmscripts";

let process: LocalNode;
let client: PublicClient;
let wallet: ReturnType<typeof createWalletClient>;
let transport: ReturnType<typeof http>;
const target = MOCK_TARGET_ADDRESS;
const tag = createEvml().use(Vault, Sim, Token, Contracts, MathModule);
const readAbi = parseAbi([
  "function getValue() view returns (uint256)",
  "function getAddress() view returns (address)",
]);
const compile = async (account: Address, body: string) =>
  (
    await new Interpreter(tag.registry, {
      account,
      chainId: 1,
      transports: { 1: transport },
    }).interpret(
      `load vault\nload token\nload contracts\nload math\nbatch !(\n${body}\n)`,
    )
  )[0] as SmartBatchAction;

beforeAll(async () => {
  process = await startNode(["--chain-id", "1"]);
  transport = http(process.url, { retryCount: 0 });
  client = createPublicClient({ transport, pollingInterval: 100 });
  wallet = createWalletClient({ account: fixtureOwner, transport });
  await client.request({
    method: "anvil_setCode",
    params: [COMPOSABLE_EXECUTOR_ADDRESS, artifacts.executor],
  } as never);
  await client.request({
    method: "anvil_setCode",
    params: [COMPOSABLE_STORAGE_ADDRESS, artifacts.storage],
  } as never);
  await installAssertionsCore(client);
  await installMockTarget(client);
});
afterAll(() => process?.kill());

function smartContext() {
  const evm = new Interpreter(tag.registry, {
    account: fixtureOwner.address,
    chainId: 1,
    transports: { 1: transport },
  });
  const module = evm.getModule("std")!;
  const plan: SmartBatchPlan = {
    version: 1,
    salt: `0x${"a1".repeat(32)}`,
    chainId: 1,
    account: fixtureOwner.address,
    route: "executor",
    executor: COMPOSABLE_EXECUTOR_ADDRESS,
    storage: COMPOSABLE_STORAGE_ADDRESS,
    steps: [],
    captures: [],
    dependencies: [],
  };
  const interpreters = {
    interpretNode: evm.interpretNode,
    interpretNodes: evm.interpretNodes,
  };
  const state = createSmartBatchState(plan, interpreters);
  const ctx = defaultCompileCtx(module, {
    ...interpreters,
    batchContext: {
      name: "batch",
      smart: true,
      smartState: state,
      hasActions: false,
    },
  });
  return { ctx, state, plan, module };
}

it("rejects foreign and unscoped values before taking a batch snapshot", async () => {
  const { ctx, state, plan } = smartContext();
  for (const scope of [null, "0x12"] as const) {
    const value = runtimeValue(rawParam(toWord(1n)), { type: "uint8" }, scope);
    await expect(state.snapshot(ctx, value)).rejects.toThrow(
      /different smart batch/,
    );
    expect(plan.steps).toHaveLength(0);
    expect(state.snapshots.has(value)).toBe(false);
  }
});

it("rejects stale inputs before deriving arithmetic, lengths or snapshots", async () => {
  const { ctx, module, plan } = smartContext();
  const amount = runtimeValue(rawParam(toWord(1n)), { type: "uint8" }, "0x12");
  const list = runtimeValue(rawParam(toWord(1n)), { type: "uint8[1]" }, "0x12");
  await withSmartCompileContext(module, ctx, async () => {
    await expect(smartArithmetic(module, "+", amount, 1n)).rejects.toThrow(
      /different smart batch/,
    );
    expect(() => smartArrayLength(module, list)).toThrow(
      /different smart batch/,
    );
    const captured = Object.assign(amount, { output: { step: 0, word: 0 } });
    await expect(snapshotSmartValue(module, [captured])).rejects.toThrow(
      /different smart batch/,
    );
  });
  expect(plan.steps).toHaveLength(0);
});

it("resolves packed CallsScript targets and unaligned dynamic calldata exactly on chain", async () => {
  const { ctx, plan, module } = smartContext();
  for (const length of [0, 1, 31, 32, 33]) {
    const payload = `0x${"ab".repeat(length)}` as const;
    const value = runtimeValue(
      rawParam(encodeAbiParameters([{ type: "bytes" }], [payload])),
      { type: "bytes" },
      plan.salt,
    );
    const to = runtimeValue(
      rawParam(toWord(BigInt(target))),
      { type: "address" },
      plan.salt,
    );
    const result = await withSmartCompileContext(module, ctx, async () =>
      encodeSmartCallScript(module, [encodeAction(to, "f(bytes)", [value])]),
    );
    if (typeof result === "string")
      throw Error("expected a runtime CallsScript");
    const resolved = await client.call({
      to: CORE_ADDRESS,
      data: encodeResolve(result.param),
    });
    const [script] = decodeAbiParameters([{ type: "bytes" }], resolved.data!);
    const data = encodeFunctionData({
      abi: parseAbi(["function f(bytes)"]),
      functionName: "f",
      args: [payload],
    });
    expect(decodeCallScript(script)).toEqual([
      { to: target.toLowerCase() as Address, data },
    ]);
  }
});

describe("shared positional constraints", () => {
  it("enforces both ends of a finite live allowance when the core reads it", async () => {
    const { ctx, module, plan } = smartContext();
    for (const amount of [0n, 1n, maxUint256 - 1n, maxUint256]) {
      const read = runtimeValue(
        rawParam(toWord(amount)),
        { type: "uint256" },
        plan.salt,
      );
      const bounded = await withSmartCompileContext(module, ctx, async () => {
        const positive = parseAmount(read, module);
        if (typeof positive === "bigint")
          throw new Error("expected a live amount");
        return boundedRuntimeAmount(module, positive, 1n, maxUint256 - 1n);
      });
      const result = client.call({
        to: CORE_ADDRESS,
        data: encodeResolve(bounded.param),
      });
      if (amount === 0n || amount === maxUint256)
        await expect(result).rejects.toThrow();
      else expect((await result).data).toBe(toWord(amount));
    }
  });

  it("uses the same canonical predicates in Assertions and the Biconomy executor", async () => {
    const either = (checks: Constraint[]): Constraint => ({
      constraintType: 6,
      referenceData: encodeAbiParameters(
        [
          {
            type: "tuple[]",
            components: [
              { name: "constraintType", type: "uint8" },
              { name: "referenceData", type: "bytes" },
            ],
          },
        ],
        [checks],
      ),
    });
    const cases: [InputParam, boolean][] = [];
    for (const value of [0n, 1n, 42n, 100n, 101n]) {
      cases.push([
        constrainWord(
          { core: CORE_ADDRESS },
          rawParam(toWord(value), [constraint("Lte", 100n)]),
          constraint("Gte", 1n),
        ),
        value >= 1n && value <= 100n,
      ]);
    }
    for (const value of [-11n, -10n, 0n, 10n, 11n]) {
      cases.push([
        rawParam(toWord(value), [
          {
            constraintType: 8,
            referenceData: `${toWord(-10n)}${toWord(10n).slice(2)}`,
          },
        ]),
        value >= -10n && value <= 10n,
      ]);
    }
    for (const value of [0n, 42n, 43n])
      cases.push([
        rawParam(toWord(value), [
          either([constraint("Eq", 0n), constraint("Eq", 42n)]),
        ]),
        value !== 43n,
      ]);
    for (const second of [9n, 10n])
      cases.push([
        rawParam(`${toWord(42n)}${toWord(second).slice(2)}`, [
          { constraintType: 7, referenceData: "0x" },
          constraint("Eq", 9n),
        ]),
        second === 9n,
      ]);
    for (const [param, expected] of cases) {
      for (const [to, data] of [
        [CORE_ADDRESS, encodeAssertParam(param)],
        [
          COMPOSABLE_EXECUTOR_ADDRESS,
          encodeComposable(
            [
              {
                functionSig: "0x00000000",
                inputParams: [param],
                outputParams: [],
              },
            ],
            "executor",
          ),
        ],
      ] as const) {
        const call = client.call({ account: fixtureOwner.address, to, data });
        if (expected) await call;
        else await expect(call).rejects.toThrow();
      }
    }
  });
});

for (const kind of ["nexus", "kernel"] as const)
  describe(`${kind} authenticated ERC-7579 smart batches`, () => {
    let account: Awaited<ReturnType<typeof deploySmartAccount>>;
    let protocol: Address;
    beforeAll(async () => {
      account = await deploySmartAccount(client, wallet, kind);
      const receipt = await client.waitForTransactionReceipt({
        hash: await wallet.deployContract({
          account: fixtureOwner,
          chain: null,
          abi: protocolArtifact.abi,
          bytecode: protocolArtifact.bytecode as `0x${string}`,
        }),
      });
      protocol = receipt.contractAddress!;
    }, 20_000);
    const readValue = () =>
      client.readContract({
        address: target,
        abi: readAbi,
        functionName: "getValue",
      });
    const submit = async (body: string) => {
      const action = await compile(account.address, body);
      const simulation = await prepareSmartAccountSimulation(
        client,
        action.plan,
      );
      await client.call({
        account: simulation.from,
        to: simulation.to,
        data: simulation.data,
      });
      const prepared = await prepareSmartAccountTransaction(
        client,
        action.plan,
      );
      const calls = "type" in prepared ? prepared.actions : [prepared];
      const hash = await account.submit(calls);
      return client.waitForTransactionReceipt({ hash });
    };
    it("reads native balances of a captured address and a live helper", async () => {
      const holder = "0x3333333333333333333333333333333333333333";
      await client.request({
        method: "anvil_setBalance",
        params: [holder, "0x2a"],
      } as never);
      const receipt = await submit(`
exec ${target} "setAddress(address)" ${holder}
exec ${target} "getAddress() returns (address)" -> [$who!]
assert [@balance!(ETH $who!) == 42]
assert [@balance!(ETH @ifElse!(@bool!($who! == ${holder}) ? ${holder} : @me)) == 42]`);
      expect(receipt.status).toBe("success");
    });
    it("checks narrow words before comparing captured values", async () => {
      const prefix = 0x11223344n << 224n;
      const check = (word: bigint, type: string, comparison: string) =>
        submit(`
exec ${target} "setValue(uint256)" ${word}
exec ${target} "getValue() returns (${type})" -> [$v!]
assert $v! ${comparison}`);
      expect((await check(prefix, "bytes4", "== 0x11223344")).status).toBe(
        "success",
      );
      await expect(
        check(prefix + 1n, "bytes4", "== 0x11223344"),
      ).rejects.toThrow();
      await expect(check(256n, "uint8", "!= 0")).rejects.toThrow();
      await expect(check(255n, "int8", "> 0")).rejects.toThrow();
    });
    it("compares nested lists captured in smart variables", async () => {
      const receipt = await submit(`
exec ${target} "setValue(uint256)" 7
set $row [1 [${target}::!{getValue()(uint256)} 3]]
set $expected [1 [7 3]]
exec ${target} "setValue(uint256)" 9
assert [$row == $expected]
assert [$row != [1 [${target}::!{getValue()(uint256)} 3]]]`);
      expect(receipt.status).toBe("success");
    });
    it("compares a captured fixed array and a dynamic view at each step", async () => {
      const values = `${protocol}::!{values(uint256)(uint256[]) 2}`;
      const receipt = await submit(`
exec ${protocol} "reset()"
set $pair ${protocol}::!{outputs()(uint256,(uint256,address),bool,bytes4,uint256[2])}[_ _ _ _ $]
set $first ${protocol}::!{quotedBalance()(uint256)}
assert [${protocol}::!{values(uint256)(uint256[]) 4} == [$first 8 9 10]]
assert [${values} == [7 8]]
assert [${values} == $pair]
exec ${protocol} "transfer(address,uint256)" @sender 0
assert [$pair == [7 8]]
assert @bool!($pair != ${values})
assert @bool!([99 100] == ${values})
exec ${protocol} "reset()"`);
      expect(receipt.status).toBe("success");
    });
    it("checks a known comparison only inside the selected live branch", async () => {
      const guarded = (n: number) => `
exec ${target} "setValue(uint256)" 7
if @bool!(${target}::!{getValue()(uint256)} == ${n}) (
  assert [[1 [2]] == [1 [3]]]
)`;
      expect((await submit(guarded(0))).status).toBe("success");
      await expect(submit(guarded(7))).rejects.toThrow();
    });
    it("snapshots assignments and selects stable, lazy runtime branches", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 7
set $saved ${target}::!{getValue()(uint256)}
if @bool!(${target}::!{getValue()(uint256)} == 7) (
  exec ${target} "setValue(uint256)" 9
  if @bool!(${target}::!{getValue()(uint256)} == 9) (
    exec ${target} "setValue(uint256)" @calc!($saved + 4)
  )
) (
  set $unused ${target}::!{revertingFunction()(uint256)}
  exec ${target} "setValue(uint256)" $unused
)
if @bool!(${target}::!{getValue()(uint256)} == 0) (
  exec ${target} "revertingFunction()"
) (
  exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 1)
)`);
      expect(await readValue()).toBe(12n);
    });
    it("executes runtime calldata and compares two live values with a live tolerance", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 7
send ${target} --data @abi.encodeCall!("setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 2))
assert [${target}::!{getValue()(uint256)} ~= @calc!(${target}::!{getValue()(uint256)} + 3)] --delta @calc!(${target}::!{getValue()(uint256)} - 6)
assert [@calc!(-1 * ${target}::!{getValue()(uint256)}) ~= -10] --delta @calc!(${target}::!{getValue()(uint256)} - 8)
exec ${target} "getValue() returns (uint256)" -> [$tolerance!]
assert [${target}::!{getValue()(uint256)} ~= 18] --delta $tolerance!
`);
      expect(await readValue()).toBe(9n);
      await expect(
        submit(
          `assert [${target}::!{getValue()(uint256)} ~= 0] --delta @calc!(${target}::!{getValue()(uint256)} - 1)`,
        ),
      ).rejects.toThrow();
    });
    it("keeps the decimal scale of a live snapshot and its tolerance", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 0
set $rate! @math:exp!(${target}::!{getValue()(uint256)})
exec ${target} "setValue(uint256)" 7
assert [$rate! == 1]
assert [$rate! ~= 0] --delta $rate!
assert [2 ~= $rate!] --delta $rate!
`);
      expect(await readValue()).toBe(7n);
      await expect(
        submit(`
exec ${target} "setValue(uint256)" 0
set $rate! @math:exp!(${target}::!{getValue()(uint256)})
assert [$rate! ~= 2.000000000000000001] --delta $rate!
`),
      ).rejects.toThrow();
      expect(await readValue()).toBe(7n);
    });
    it("bounds runtime until loops and reverts atomically on exhaustion", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 0
loop until @bool!(${target}::!{getValue()(uint256)} >= 3) --max-iterations 4 (
  exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 1)
)
`);
      expect(await readValue()).toBe(3n);
      await expect(
        submit(`
exec ${target} "setValue(uint256)" 0
loop until @bool!(${target}::!{getValue()(uint256)} >= 3) --max-iterations 2 (
  exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 1)
)
`),
      ).rejects.toThrow();
      expect(await readValue()).toBe(3n);
    });
    it("continues fixed iterations and breaks a runtime array without leaking loop guards", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 0
loop $i of [1 2 3 4] (
  exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 1)
  if @bool!(@calc!(${target}::!{getValue()(uint256)} % 10) == 2) (
    loop continue
    exec ${target} "revertingFunction()"
  )
  exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 10)
)
assert [${target}::!{getValue()(uint256)} == 34]
exec ${protocol} "reset()"
loop $amount of ${protocol}::!{values(uint256)(uint256[]) 3} --max-iterations 3 (
  exec ${target} "setValue(uint256)" $amount
  if @bool!(${target}::!{getValue()(uint256)} == 8) (
    loop break
    exec ${target} "revertingFunction()"
  )
  exec ${target} "setAddress(address)" @sender
)
assert [${target}::!{getValue()(uint256)} == 8]
exec ${target} "setValue(uint256)" 99
`);
      expect(await readValue()).toBe(99n);
    });
    it("breaks only the nearest nested loop and preserves false exit branches", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 0
loop $outer of [1 2] (
  loop $inner of [1 2 3] (
    exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 1)
    if @bool!(${target}::!{getValue()(uint256)} > 0) (
      if @bool!(${target}::!{getValue()(uint256)} == 999) (
        loop continue
      )
      loop break
    )
    exec ${target} "revertingFunction()"
  )
  exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 10)
)
`);
      expect(await readValue()).toBe(22n);
    });
    it("supports break and continue in until loops without evaluating exited iterations", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 0
loop until @bool!(${target}::!{getValue()(uint256)} >= 100) --max-iterations 4 (
  exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 1)
  if @bool!(${target}::!{getValue()(uint256)} < 3) (
    loop continue
  )
  loop break
  exec ${target} "revertingFunction()"
)
assert [${target}::!{getValue()(uint256)} == 3]
loop until false --max-iterations 2 (
  if @bool!(${target}::!{getValue()(uint256)} == 3) (
    loop break
  )
  exec ${target} "revertingFunction()"
)
`);
      expect(await readValue()).toBe(3n);
      await expect(
        submit(`loop until false --max-iterations 2 (
if @bool!(${target}::!{getValue()(uint256)} == 3) (
loop continue
)
)`),
      ).rejects.toThrow();
    });
    it("resets runtime-array continues and isolates loops in user-defined commands", async () => {
      await submit(`
exec ${protocol} "reset()"
exec ${target} "setValue(uint256)" 0
def once "" (
  loop $unused of [1 2] (
    exec ${target} "setValue(uint256)" @calc!(${target}::!{getValue()(uint256)} + 1)
    if @bool!(${target}::!{getValue()(uint256)} > 0) (
      loop break
    )
  )
)
loop $amount of ${protocol}::!{values(uint256)(uint256[]) 3} --max-iterations 3 (
  if @bool!($amount == 8) (
    loop continue
  )
  once
)
assert [${target}::!{getValue()(uint256)} == 2]
exec ${target} "setValue(uint256)" 1
loop until @bool!(@calc!(10 // ${target}::!{getValue()(uint256)}) == 0) --max-iterations 3 (
  exec ${target} "setValue(uint256)" 0
  loop break
)
assert [${target}::!{getValue()(uint256)} == 0]
`);
      expect(await readValue()).toBe(0n);
    });
    it("reads the live argument of a definition once, where it is called (S26)", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 5
def twice "$n!: number" (
  exec ${target} "setValue(uint256)" @calc!($n! + 1)
  exec ${target} "setValue(uint256)" @calc!($n! + 1)
)
twice ${target}::!{getValue()(uint256)}
`);
      expect(await readValue()).toBe(6n);
    });
    it("snapshots runtime array elements before iteration and token transfers", async () => {
      await submit(`
exec ${protocol} "reset()"
loop $amount of ${protocol}::!{values(uint256)(uint256[]) 2} --max-iterations 3 (
  exec ${protocol} "transfer(address,uint256)" @sender $amount
  exec ${target} "setValue(uint256)" $amount
)
`);
      expect(await readValue()).toBe(8n);
      await submit(`
exec ${protocol} "reset()"
token:disperse ${protocol} ${protocol}::!{recipients()(address[])} ${protocol}::!{values(uint256)(uint256[]) 2} --max-recipients 3
`);
      for (const [to, amount] of [
        ["0x0000000000000000000000000000000000001234", 7n],
        ["0x0000000000000000000000000000000000002345", 8n],
      ] as const) {
        expect(
          await client.readContract({
            address: protocol,
            abi: parseAbi([
              "function transferred(address) view returns (uint256)",
            ]),
            functionName: "transferred",
            args: [to],
          }),
        ).toBe(amount);
      }
      await expect(
        submit(`loop $x of ${protocol}::!{values(uint256)(uint256[]) 3} --max-iterations 2 (
exec ${target} "setValue(uint256)" $x
)`),
      ).rejects.toThrow();
    });
    it("keeps the same live token for every recipient even when transfer changes the selection", async () => {
      const recipients = [
        "0x0000000000000000000000000000000000001234",
        "0x0000000000000000000000000000000000002345",
      ] as const;
      const token = `@ifElse!(@bool!(${protocol}::!{quotedBalance()(uint256)} == 7) ? ${protocol} : ${target})`;
      for (const [list, amount] of [
        [`[${recipients.join(" ")}]`, 41n],
        [`${protocol}::!{recipients()(address[])}`, 42n],
      ] as const) {
        await submit(`exec ${protocol} "reset()"
token:disperse ${token} ${list} ${amount} --max-recipients 2`);
        for (const to of recipients)
          expect(
            await client.readContract({
              address: protocol,
              abi: parseAbi([
                "function transferred(address) view returns (uint256)",
              ]),
              functionName: "transferred",
              args: [to],
            }),
          ).toBe(amount);
      }
    });

    it("pairs dynamic recipients with fixed-size live amounts below the limit", async () => {
      await submit(`
token:disperse ${protocol} ${protocol}::!{recipients()(address[])} ${protocol}::!{outputs()(uint256,(uint256,address),bool,bytes4,uint256[2])}[_ _ _ _ $] --max-recipients 3
`);
      expect(
        await client.readContract({
          address: protocol,
          abi: parseAbi([
            "function transferred(address) view returns (uint256)",
          ]),
          functionName: "transferred",
          args: ["0x0000000000000000000000000000000000002345"],
        }),
      ).toBe(8n);
    });

    it("checks a live fixed-size list against the requested recipient limit", async () => {
      await expect(
        compile(
          account.address,
          `token:disperse ${protocol} ${protocol}::!{pair()(address[2])} 1 --max-recipients 1`,
        ),
      ).rejects.toThrow("iteration limit");
    });

    it("checks a live fixed-size list against the requested loop limit", async () => {
      await expect(
        compile(
          account.address,
          `loop $x of ${protocol}::!{pair()(uint256[2])} --max-iterations 1 (
  exec ${target} "setValue(uint256)" $x
)`,
        ),
      ).rejects.toThrow("iteration limit");
    });

    it("handles empty collections, fixed-array assignments and literal disperse amounts", async () => {
      await submit(`
exec ${target} "setValue(uint256)" 17
loop $x of ${protocol}::!{values(uint256)(uint256[]) 0} --max-iterations 1 (
  exec ${target} "revertingFunction()"
)
assert [${target}::!{getValue()(uint256)} == 17]
set [$first $second] ${protocol}::!{outputs()(uint256,(uint256,address),bool,bytes4,uint256[2])}[_ _ _ _ $]
loop $x of [$first $second] (
  exec ${target} "setValue(uint256)" $x
)
token:disperse ${protocol} ${protocol}::!{recipients()(address[])} [3 4] --max-recipients 3
`);
      expect(await readValue()).toBe(8n);
      expect(
        await client.readContract({
          address: protocol,
          abi: parseAbi([
            "function transferred(address) view returns (uint256)",
          ]),
          functionName: "transferred",
          args: ["0x0000000000000000000000000000000000002345"],
        }),
      ).toBe(4n);
      await expect(
        submit(
          `token:disperse ${protocol} ${protocol}::!{recipients()(address[])} [3] --max-recipients 2`,
        ),
      ).rejects.toThrow();
    });
    for (const [salt, signature] of [
      ["01", "constructor(uint256)"],
      ["02", "(uint256)"],
      ["03", "uint256"],
    ])
      it(`deploys CREATE3 with live bytecode, value and the constructor signature ${signature}`, async () => {
        await submit(`
exec ${target} "setValue(uint256)" 7
contracts:deploy ${protocol}::!{creationCode()(bytes)} --via ${protocol} --create3 0x${"00".repeat(31)}${salt} --constructor "${signature}" --constructor-args [${target}::!{getValue()(uint256)}] --value ${target}::!{getValue()(uint256)} => [$child]
assert [$child::!{amount()(uint256)} == 7]
assert [@balance!(ETH $child) == 7]
`);
      });
    it("preserves caller identity, capture namespaces and account ownership", async () => {
      await submit(
        `exec ${target} "setValue(uint256)" 82\nexec ${target} "getValue() returns (uint256)" -> [$x]\nexec ${target} "setValue(uint256)" @calc!($x + 1)\nexec ${target} "caller() returns (address)" -> [$caller]\nexec ${target} "setAddress(address)" $caller`,
      );
      expect(await readValue()).toBe(83n);
      expect(
        (
          await client.readContract({
            address: target,
            abi: readAbi,
            functionName: "getAddress",
          })
        ).toLowerCase(),
      ).toBe(account.address.toLowerCase());
      expect(String(await account.owner()).toLowerCase()).toBe(
        fixtureOwner.address.toLowerCase(),
      );
    });
    it("interleaves exact native transfers and smart segments in an authenticated outer batch", async () => {
      const before = await client.getBalance({ address: fixtureOwner.address });
      const accountBefore = await client.getBalance({
        address: account.address,
      });
      await submit(
        `exec ${target} "setValue(uint256)" 41\nsend ${fixtureOwner.address} --value 123\nexec ${target} "getValue() returns (uint256)" -> [$x]\nexec ${target} "setValue(uint256)" @calc!($x + 1)`,
      );
      expect(await readValue()).toBe(42n);
      expect(
        await client.getBalance({ address: account.address }),
      ).toBeLessThanOrEqual(accountBefore - 123n);
      expect(before).toBeGreaterThan(0n);
    });
    it("reverts all steps when a later call fails", async () => {
      const previous = await readValue();
      const action = await compile(
        account.address,
        `exec ${target} "setValue(uint256)" 999\nexec ${target} "revertingFunction()"`,
      );
      const prepared = await prepareSmartAccountTransaction(
        client,
        action.plan,
      );
      await client.waitForTransactionReceipt({
        hash: await account.submit(
          "type" in prepared ? prepared.actions : [prepared],
        ),
      });
      expect(await readValue()).toBe(previous);
    });
    it("snapshots a runtime approval amount once, zero-resets and captures the primary protocol output", async () => {
      await client.waitForTransactionReceipt({
        hash: await account.submit([
          {
            to: protocol,
            data: encodeFunctionData({
              abi: protocolArtifact.abi,
              functionName: "approve",
              // The token takes no more than it deposits: 7 replaces it.
              args: [protocol, 5n],
            }),
          },
        ]),
      });
      await client.waitForTransactionReceipt({
        hash: await wallet.writeContract({
          account: fixtureOwner,
          chain: null,
          address: protocol,
          abi: protocolArtifact.abi,
          functionName: "reset",
        }),
      });
      await submit(
        `vault:deposit @balance!(${protocol} @sender) into ${protocol} --allowance exact -> [$shares]\nexec ${target} "setValue(uint256)" $shares`,
      );
      expect(
        await client.readContract({
          address: protocol,
          abi: protocolArtifact.abi,
          functionName: "deposited",
        }),
      ).toBe(7n);
      expect(
        await client.readContract({
          address: protocol,
          abi: protocolArtifact.abi,
          functionName: "zeroResets",
        }),
      ).toBe(1n);
      expect(
        await client.readContract({
          address: protocol,
          abi: protocolArtifact.abi,
          functionName: "approvals",
        }),
      ).toBe(2n);
      expect(await readValue()).toBe(14n);
    });
    it("snapshots the live vault receiver before its approval", async () => {
      const receiver = `@ifElse!(@bool!(${protocol}::!{quotedBalance()(uint256)} == 7) ? ${target} : ${protocol})`;
      await submit(
        `exec ${protocol} "reset()"\nvault:deposit 23 into ${protocol} --to ${receiver} --allowance exact`,
      );
      expect(
        String(
          await client.readContract({
            address: protocol,
            abi: protocolArtifact.abi,
            functionName: "receiver",
          }),
        ).toLowerCase(),
      ).toBe(target.toLowerCase());
    });
    it("executes nested ABI inputs and destructures static tuples, arrays and ignored outputs", async () => {
      await submit(
        `exec ${protocol} "outputs() returns (uint256,(uint256,address),bool,bytes4,uint256[2])" -> [$a [$b _] $ok $tag [$c $d]]\nexec ${protocol} "nested((uint256,address)[],string,bytes)" [[@calc!($a + $b + $c + $d) @sender]] "hello" 0x1234`,
      );
      expect(
        await client.readContract({
          address: protocol,
          abi: protocolArtifact.abi,
          functionName: "deposited",
        }),
      ).toBe(26n);
      expect(
        String(
          await client.readContract({
            address: protocol,
            abi: protocolArtifact.abi,
            functionName: "receiver",
          }),
        ).toLowerCase(),
      ).toBe(account.address.toLowerCase());
    });
    it("uses the connected provider for a mixed authenticated batch and rejects wallet identity/mode failures before signing", async () => {
      let submitted = 0;
      let rejectWallet = false;
      const provider = createWalletClient({
        account: account.address,
        transport: custom({
          request: async ({ method, params }) => {
            if (method === "eth_accounts" || method === "eth_requestAccounts")
              return [account.address];
            if (method === "eth_chainId") return "0x1";
            if (method === "wallet_switchEthereumChain") return null;
            if (method === "wallet_sendCalls") {
              if (rejectWallet) throw new Error("wallet rejected smart batch");
              submitted++;
              const request = (params as any[])[0];
              expect(request.atomicRequired).toBe(true);
              return {
                id: await account.submit(
                  request.calls.map((call: any) => ({
                    to: call.to,
                    data: call.data,
                    value: BigInt(call.value ?? 0),
                  })),
                ),
              };
            }
            if (method === "wallet_getCallsStatus") {
              const hash = (params as any[])[0];
              const receipt = await client.waitForTransactionReceipt({ hash });
              return {
                version: "2.0.0",
                id: hash,
                chainId: "0x1",
                atomic: true,
                status: receipt.status === "success" ? 200 : 500,
                receipts: [
                  {
                    status: receipt.status === "success" ? "0x1" : "0x0",
                    logs: receipt.logs,
                    transactionHash: hash,
                    blockHash: receipt.blockHash,
                    blockNumber: `0x${receipt.blockNumber.toString(16)}`,
                    gasUsed: `0x${receipt.gasUsed.toString(16)}`,
                  },
                ],
              };
            }
            throw new Error(`Unexpected wallet method ${method}`);
          },
        }),
      });
      const handlers = makeDefaultHandlers({
        account: account.address,
        maximizeGasLimit: false,
      });
      const ctx: ActionHandlerCtx = {
        walletClient: provider,
        getPublicClient: () => client,
        report: silentReport,
        next: async (action) =>
          "type" in action && action.type === "batched"
            ? handlers.batched(action, ctx)
            : handlers.transaction(action as any, ctx),
      };
      const action = await compile(
        account.address,
        `exec ${target} "setValue(uint256)" 93\nsend ${fixtureOwner.address} --value 1\nexec ${target} "getValue() returns (uint256)" -> [$x]`,
      );
      await handlers.smartBatch(action, ctx);
      expect(submitted).toBe(1);
      expect(await readValue()).toBe(93n);
      const wrong = { ...ctx, walletClient: wallet };
      await expect(handlers.smartBatch(action, wrong)).rejects.toThrow(
        "smart-account address",
      );
      const modes = {
        ...client,
        readContract: async (args: any) =>
          args.functionName === "supportsExecutionMode"
            ? false
            : client.readContract(args),
      };
      await expect(
        prepareSmartAccountTransaction(modes as any, action.plan),
      ).rejects.toThrow("reverting single");
      await expect(
        prepareSmartAccountTransaction(
          { ...client, getChainId: async () => 10 } as any,
          action.plan,
        ),
      ).rejects.toThrow("RPC chain");
      await expect(
        prepareSmartAccountTransaction(
          { ...client, getCode: async () => "0x1234" } as any,
          action.plan,
        ),
      ).rejects.toThrow("bytecode");
      expect(submitted).toBe(1);
      rejectWallet = true;
      await expect(handlers.smartBatch(action, ctx)).rejects.toThrow(
        "wallet rejected smart batch",
      );
      expect(submitted).toBe(1);
    });
    it("reverts earlier protocol writes when an assertion fails", async () => {
      const before = await readValue();
      const action = await compile(
        account.address,
        `exec ${target} "setValue(uint256)" 987\nassert [@balance!(ETH @sender) > 1000000000000000000000000000000000]`,
      );
      const tx = await prepareSmartAccountTransaction(client, action.plan);
      const receipt = await client.waitForTransactionReceipt({
        hash: await account.submit("type" in tx ? tx.actions : [tx]),
      });
      expect(await readValue()).toBe(before);
      if (kind === "kernel") expect(receipt.status).toBe("reverted");
      else
        expect(() =>
          checkSmartAccountReceipt(action.plan, account.entryPoint, receipt),
        ).toThrow("UserOperation reverted");
    });
    it("simulates the installed account through its EntryPoint on ethereumjs", async () => {
      const before = await readValue();
      const interpreter = new Interpreter(tag.registry, {
        account: account.address,
        chainId: 1,
        transports: { 1: transport },
      });
      await interpreter.interpret(
        `load sim\nsim:fork --using ethereumjs (\nbatch !(\nexec ${target} "setValue(uint256)" 615\nexec ${target} "caller() returns (address)" -> [$caller]\nexec ${target} "setAddress(address)" $caller\n)\nsim:expect @bool(@get(${target} "getValue()(uint256)") == 615)\nsim:expect @bool(@get(${target} "getAddress()(address)") == @sender)\n)`,
      );
      expect(await readValue()).toBe(before);
    }, 30_000);
    it("rejects accounts without the installed executor before submission", async () => {
      const missing = await deploySmartAccount(client, wallet, kind, false);
      const action = await compile(
        missing.address,
        `exec ${target} "setValue(uint256)" 11`,
      );
      await expect(
        prepareSmartAccountTransaction(client, action.plan),
      ).rejects.toThrow("already be installed");
    }, 20_000);
  });
