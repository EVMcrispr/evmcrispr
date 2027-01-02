import { describe, expect, it } from "bun:test";
import {
  BindingsSpace,
  defineCommand,
  ErrorException,
  passOn,
} from "@evmcrispr/sdk";
import { plannedActions, type SmartBatchAction } from "@evmcrispr/sdk/host";
import {
  COMPOSABLE_EXECUTOR_ABI,
  getSmartCompileContext,
  type Live,
  lowerSmartBatch,
  rawParam,
  runtimeValue,
  toWord,
} from "@evmcrispr/sdk/onchain";
import {
  deserializeSmartBatchPlan,
  serializeSmartBatchPlan,
  smartLoopControl,
} from "@evmcrispr/sdk/onchain/compiler";
import { custom, decodeFunctionData } from "viem";
import { createEvml, Interpreter, parseScript } from "../../../src/index.ts";

const account = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const tag = createEvml();
const compile = async (body: string, salt = "") => {
  const interpreter = new Interpreter(tag.registry, {
    account,
    chainId: 1,
    transports: {
      1: custom({
        request: async () => {
          throw new Error("Unexpected RPC during compilation");
        },
      }),
    },
  });
  return (
    await interpreter.interpret(`batch ${salt} !(\n${body}\n)`)
  )[0] as SmartBatchAction;
};

describe("smart batch compiler", () => {
  it("parses bangs and nested capture placeholders", () => {
    const result = parseScript(
      `safe:execute ${account} !(\nexec ${target} "f() returns ((uint256,address),bool)" -> [[$x _] $ok]\n)`,
    );
    expect(result.errors).toEqual([]);
    expect(result.ast.body[0].name).toBe("execute");
    expect((result.ast.body[0].args[1] as any).body[0].returnCapture).toEqual([
      ["x", null],
      "ok",
    ]);
  });
  it("serializes ordered output dependencies and deterministic lowering", async () => {
    const salt = `--salt 0x${"ab".repeat(32)}`;
    const body = `exec ${target} "f() returns (uint256,address)" -> [$amount $to]\nexec $to "g(uint256)" $amount`;
    const action = await compile(body, salt);
    expect(action.plan.captures.map((c) => [c.name, c.step, c.word])).toEqual([
      ["amount", 0, 0],
      ["to", 0, 1],
    ]);
    expect(structuredClone(action)).toEqual(action);
    expect(lowerSmartBatch(action.plan)).toEqual(
      lowerSmartBatch((await compile(body, salt)).plan),
    );
    expect(action.plan.steps).toHaveLength(2);
    const consumer = action.plan.steps[1];
    if (consumer.kind !== "composable") throw Error("expected composable step");
    expect(consumer.dynamicFields).toEqual(["target", "arg1"]);
    expect(consumer.reads).toEqual([
      { name: "amount", step: 0, word: 0 },
      { name: "to", step: 0, word: 1 },
    ]);
    expect(consumer.call?.args[0]).toMatchObject({
      kind: "runtime-value",
      abiType: { type: "uint256" },
      batchId: action.plan.salt,
      operand: {
        kind: "call",
        cat: "Uint",
        param: { paramData: expect.any(String) },
      },
      output: { step: 0, word: 0 },
    });
    const tx = lowerSmartBatch(action.plan)[0];
    expect(
      decodeFunctionData({ abi: COMPOSABLE_EXECUTOR_ABI, data: tx.data! })
        .functionName,
    ).toBe("executeComposableCall");
  });
  it("captures the first output without requiring slots for trailing outputs", async () => {
    const action = await compile(
      `exec ${target} "f() returns (uint256,address,bool)" -> [$result]`,
    );
    expect(
      action.plan.captures.map((c) => [c.name, c.word, c.type.type]),
    ).toEqual([["result", 0, "uint256"]]);
  });
  it("requires a smart block for return slots while retaining ordinary event capture", async () => {
    const interpreter = new Interpreter(tag.registry, { account, chainId: 1 });
    await expect(
      interpreter.interpret(
        `exec ${target} "f() returns (uint256)" -> [$result]`,
      ),
    ).rejects.toThrow("return capture is only valid");
  });
  it("allocates fresh salts by default", async () => {
    const body = `exec ${target} "f() returns (uint256)" -> [$x]`;
    expect((await compile(body)).plan.salt).not.toBe(
      (await compile(body)).plan.salt,
    );
  });
  it("keeps exact short calldata in outer transactions", async () => {
    const action = await compile(
      `exec ${target} "f()"\nsend ${target} --data 0x1234 --value 1\nexec ${target} "g()"`,
    );
    const calls = lowerSmartBatch(action.plan);
    expect(calls).toHaveLength(3);
    expect(calls[1]).toEqual({ to: target, data: "0x1234", value: 1n });
  });
  it("rejects dynamic returns, undeclared outputs, and use before definition", async () => {
    await expect(
      compile(`exec ${target} "f() returns (bytes)" -> [$x]`),
    ).rejects.toThrow("static ABI results");
    await expect(compile(`exec ${target} "f()" -> [$x]`)).rejects.toThrow(
      "ABI outputs",
    );
    await expect(
      compile(
        `exec ${target} "g(uint256)" $x\nexec ${target} "f() returns (uint256)" -> [$x]`,
      ),
    ).rejects.toThrow();
  });
  it("copies runtime bindings without leaking them outside the batch", async () => {
    const prefix = `exec ${target} "f() returns (uint256)" -> [$x]\n`;
    expect(
      (
        await compile(
          `${prefix}set $copy $x\nexec ${target} "g(uint256)" $copy`,
        )
      ).plan.steps,
    ).toHaveLength(2);
    await expect(
      compile(`${prefix}if $x (\nexec ${target} "g()"\n)`),
    ).rejects.toThrow("runtime");
    const interpreter = new Interpreter(tag.registry, { account, chainId: 1 });
    await expect(
      interpreter.interpret(
        `batch !(\n${prefix})\nexec ${target} "g(uint256)" $x`,
      ),
    ).rejects.toThrow();
  });
  it("reassigns destructured runtime bindings locally", async () => {
    const evm = new Interpreter(tag.registry, { account, chainId: 1 });
    const [action] = await evm.interpret(`set $x 1
batch !(
set $x ${target}::!{f()(uint256)}
set [$x] [2]
exec ${target} "g(uint256)" $x
)`);
    expect(String(evm.getBinding("$x", BindingsSpace.USER))).toBe("1");
    const step = (action as SmartBatchAction).plan.steps.at(-1)!;
    expect(step.kind === "composable" && step.call?.args).toEqual([2n]);
  });
  it("requires a lexical loop and preserves def boundaries for runtime exits", async () => {
    const guard = `@bool!(${target}::!{f()(uint256)} > 0)`;
    for (const control of ["break", "continue"]) {
      await expect(
        compile(`if ${guard} (
loop ${control}
)`),
      ).rejects.toThrow("inside a loop");
      await expect(
        compile(`def escape "" (
loop ${control}
)
loop $i of [1 2] (
if ${guard} (
escape
)
)`),
      ).rejects.toThrow("inside a loop");
      await expect(
        compile(`loop $i of [1] (
if ${guard} (
loop ${control} extra
)
)`),
      ).rejects.toThrow("takes no arguments");
    }
  });
  it("keeps earlier snapshots and discards only the refused command's reads", async () => {
    const evm = new Interpreter(createEvml().registry, { account, chainId: 1 });
    const commands = evm.getModule("std")!.commands;
    let previous: Live | undefined;
    let discarded: Live | undefined;
    const kept: Live[] = [];
    const retried: Live[] = [];
    for (const name of ["remember", "discardread", "reuse"]) {
      commands[name] = defineCommand({
        name,
        smartSupport: { kind: "runtime" },
        args: [],
        async run(module) {
          const ctx = getSmartCompileContext(module)!;
          const state = ctx.interpreters.batchContext!.smartState!;
          const amount = (word: bigint) => ({
            ...runtimeValue(
              rawParam(toWord(word)),
              { type: "uint256" },
              state.plan.salt,
            ),
            scale: 6,
          });
          previous ??= amount(1n);
          discarded ??= amount(2n);
          if (name === "discardread") {
            retried.push(await state.snapshot(ctx, discarded));
            throw new ErrorException("discard partial read");
          }
          kept.push(await state.snapshot(ctx, previous));
          if (name === "reuse")
            retried.push(await state.snapshot(ctx, discarded));
          return passOn([{ to: target, data: "0x12345678" }]);
        },
      });
    }
    const [action] = await evm.interpret(`batch !(
      remember
      discardread =!> $failed
      reuse
    )`);
    expect(kept[0].scale).toBe(6);
    expect(kept[1]).toBe(kept[0]);
    expect(retried).toHaveLength(2);
    expect(retried[1]).not.toBe(retried[0]);
    const { plan } = action as SmartBatchAction;
    const restored = deserializeSmartBatchPlan(serializeSmartBatchPlan(plan));
    expect(lowerSmartBatch(restored)).toEqual(lowerSmartBatch(plan));
    const steps = restored.steps;
    expect(steps.map((step) => step.label)).toEqual([
      "snapshot runtime value",
      "remember",
      "snapshot runtime value",
      "reuse",
    ]);
  });

  it("restores cross-chain routing after a refused command", async () => {
    for (const prior of [false, true]) {
      const evm = new Interpreter(createEvml().registry, {
        account,
        chainId: 1,
      });
      evm.getModule("std")!.commands.remote = defineCommand({
        name: "remote",
        smartSupport: { kind: "runtime" },
        args: [],
        async run() {
          return passOn([{ to: target, data: "0x12345678", crossChain: true }]);
        },
      });
      const [action] = await evm.interpret(`batch !(
        ${prior ? "remote" : ""}
        remote -> [$unavailable] =!> $failed
        send @me --value 1
      )`);
      const plan = (action as SmartBatchAction).plan;
      expect(plan.steps).toHaveLength(prior ? 2 : 1);
      expect(String(evm.getBinding("$failed", BindingsSpace.USER))).toBe(
        "true",
      );
      expect(plan.crossChain).toBe(prior ? true : undefined);
    }
  });

  it("refuses a module's conditional loop exit without a surrounding loop", async () => {
    const evm = new Interpreter(createEvml().registry, { account, chainId: 1 });
    evm.getModule("std")!.commands.leave = defineCommand({
      name: "leave",
      smartSupport: { kind: "runtime" },
      args: [],
      async run(module) {
        await smartLoopControl(module, "break");
      },
    });
    await expect(
      evm.interpret(`batch !(
      if @bool!(${target}::!{f()(uint256)} > 0) (
        leave
      )
    )`),
    ).rejects.toThrow("inside a loop");
  });

  it("restores loop flags when a caught command fails after emitting a control step", async () => {
    const evm = new Interpreter(tag.registry, { account, chainId: 1 });
    evm.getModule("std")!.commands.discard = defineCommand({
      name: "discard",
      smartSupport: { kind: "runtime" },
      args: [],
      async run(module) {
        await smartLoopControl(module, "break");
        throw new ErrorException("discard partial control flow");
      },
    });
    const [action] = await evm.interpret(`batch !(
loop $i of [1] (
if @bool!(${target}::!{f()(uint256)} > 0) (
discard =?!> $failed
)
exec ${target} "g(uint256)" 7
)
)`);
    const plan = (action as SmartBatchAction).plan;
    expect(plan.steps).toHaveLength(2);
    const tail = plan.steps.at(-1)!;
    expect(tail.kind === "composable" && tail.condition).toBeUndefined();
  });
  it("marks only calls inside the runtime condition as conditional", async () => {
    const { plan } = await compile(`if @bool!(${target}::!{f()(uint256)} > 0) (
exec ${target} "g(uint256)" 1
)
exec ${target} "g(uint256)" 2`);
    expect(plannedActions(plan).map((entry) => entry.conditional)).toEqual([
      true,
      false,
    ]);
  });

  it("scopes conditional bindings and rejects unsupported branch effects", async () => {
    const condition = `@bool!(${target}::!{f()(uint256)} > 0)`;
    await expect(
      compile(`if ${condition} (
set $branch 7
)
exec ${target} "g(uint256)" $branch`),
    ).rejects.toThrow();
    await expect(
      compile(`if ${condition} (
print hello
)`),
    ).rejects.toThrow("build-time operations");
    await expect(
      compile(`if ${condition} (
exec ${target} "f() returns (uint256)" -> [$x]
)`),
    ).rejects.toThrow("conditional output storage");
    await expect(
      compile(`if ${condition} (
send ${target} --value 1
)`),
    ).rejects.toThrow("short calldata");
  });
  it("rejects build-time effects after a conditional loop continue", async () => {
    await expect(
      compile(`loop $i of [1] (
  if @bool!(${target}::!{f()(uint256)} > 0) (
    loop continue
  )
  print hello
)`),
    ).rejects.toThrow("build-time operations");
  });

  it("iterates repeated record keys as ordered pairs in a smart batch", async () => {
    const { plan } = await compile(`loop $pair of [rate:11 rate:22] (
  set [$key $amount] $pair
  exec ${target} "g(string,uint256)" $key $amount
)`);
    expect(
      plan.steps.map((step) => step.kind === "composable" && step.call?.args),
    ).toEqual([
      ["rate", 11n],
      ["rate", 22n],
    ]);
  });

  it("validates runtime loop bounds and array element types", async () => {
    for (const [limit, message] of [
      [0, "between 1 and 256"],
      [257, "between 1 and 256"],
      [1.5, "--max-iterations takes a whole number"],
    ] as const) {
      await expect(
        compile(`loop $x of ${target}::!{values()(uint256[])} --max-iterations ${limit} (
exec ${target} "g(uint256)" $x
)`),
      ).rejects.toThrow(message);
    }
    await expect(
      compile(`loop $x of ${target}::!{f()(uint256)} (
exec ${target} "g(uint256)" $x
)`),
    ).rejects.toThrow("runtime array");
    const action = await compile(`set [$x $y] ${target}::!{values()(uint256[2])}
loop $v of [$x $y] (
exec ${target} "g(uint256)" $v
)`);
    expect(
      action.plan.steps.filter(
        (step) => step.kind === "composable" && step.call?.abi.name === "g",
      ),
    ).toHaveLength(2);
  });
  it("keeps arbitrary runtime byte selectors and dynamic snapshots explicit", async () => {
    await expect(
      compile(`send ${target} --data ${target}::!{data()(bytes)}`),
    ).rejects.toThrow("known selector");
    await expect(
      compile(`set $data ${target}::!{data()(bytes)}`),
    ).rejects.toThrow("static ABI values");
    await expect(
      compile(
        `assert [${target}::!{f()(uint256)} ~= ${target}::!{g()(uint256)}] --delta -1`,
      ),
    ).rejects.toThrow("nonnegative");
  });
  it("uses a build-time read before the first smart action, even after a caught refusal", async () => {
    const reads: string[] = [];
    const evm = new Interpreter(tag.registry, {
      account,
      chainId: 1,
      transports: {
        1: custom({
          request: async ({ method }) => {
            if (method === "eth_getBlockByNumber")
              return { number: "0x10", hash: toWord(1n), timestamp: "0x1" };
            reads.push(method);
            if (method !== "eth_call") throw new Error(method);
            return toWord(37n);
          },
        }),
      },
    });
    const [action] = await evm.interpret(`batch !(
      send ${target} --gas 21000 =!> $failed
      set $amount ${target}::{amount()(uint256)}
      exec ${target} "g(uint256)" $amount
    )`);
    const steps = (action as SmartBatchAction).plan.steps;
    expect(steps).toHaveLength(1);
    expect(steps[0].kind === "composable" && steps[0].call?.args).toEqual([
      37n,
    ]);
    expect(reads).toEqual(["eth_call"]);
  });

  it("retains ordinary read restrictions and rejects per-step envelopes", async () => {
    await expect(
      compile(
        `exec ${target} "g()"\nexec ${target} "h(uint256)" @balance(ETH @sender)`,
      ),
    ).rejects.toThrow();
    await expect(compile(`send ${target} --gas 21000`)).rejects.toThrow(
      "per-call gas",
    );
    await expect(compile(`batch (\nexec ${target} "g()"\n)`)).rejects.toThrow();
    await expect(compile(`switch 10`)).rejects.toThrow();
  });
  it("compiles nested ABI literals and checks captured types", async () => {
    const action = await compile(
      `exec ${target} "f() returns (uint256)" -> [$x]\nexec ${target} "g((uint256,address)[],uint8)" [[$x @sender]] $x`,
    );
    expect(action.plan.steps).toHaveLength(2);
    await expect(
      compile(
        `exec ${target} "f() returns (bool)" -> [$x]\nexec ${target} "g(uint256)" $x`,
      ),
    ).rejects.toThrow("expected uint256");
  });
  it("expands compile-time loops and user-defined commands without evaluating captured arguments", async () => {
    const action = await compile(
      `def relay "$x: number" (\nexec ${target} "g(uint256)" $x\n)\nexec ${target} "f() returns (uint256)" -> [$x]\nloop $i of [1 2] (\nrelay $x\n)`,
    );
    expect(action.plan.steps).toHaveLength(3);
  });
  it("does not restore a plan with a coerced salt or unsupported route", async () => {
    const { plan } = await compile(`send ${target} --value 4`);
    const raw = JSON.parse(serializeSmartBatchPlan(plan));
    for (const change of [
      { salt: [plan.salt] },
      { route: "unknown" },
      { chainId: 0 },
      { account: "0x12" },
      { version: 2 },
      { steps: null },
    ])
      expect(() =>
        deserializeSmartBatchPlan(JSON.stringify({ ...raw, ...change })),
      ).toThrow("invalid smart-batch plan");
  });

  it("rejects an ambiguous step instead of treating it as a transaction when lowering", async () => {
    const { plan } = await compile(`send ${target} --value 4`);
    const [step] = plan.steps;
    for (const change of [
      { steps: [{ ...step, kind: "other" }] },
      { steps: [{ ...step, action: null }] },
      { steps: [{ ...step, action: { to: target, operation: 2 } }] },
      { steps: [{ ...step, action: { to: target, data: "0x123" } }] },
      { crossChain: "false" },
    ])
      expect(() =>
        deserializeSmartBatchPlan(
          serializeSmartBatchPlan({ ...plan, ...change } as typeof plan),
        ),
      ).toThrow("invalid smart-batch plan");
  });

  it("rejects a restored call with malformed wire inputs", async () => {
    const { plan } = await compile(`exec ${target} "f(uint256)" 4`);
    const [step] = plan.steps;
    if (step.kind !== "composable") throw Error("expected composable step");
    const [to, value, data] = step.execution.inputParams;
    for (const inputParams of [
      [value, to, data],
      [to, { ...value, paramData: "0x00" }, data],
      [to, value, { ...data, fetcherType: 3 }],
      [to, value, { ...data, paramData: ["0x00"] }],
      [],
    ]) {
      const raw = JSON.parse(serializeSmartBatchPlan(plan));
      raw.steps[0].execution.inputParams = inputParams;
      expect(() => deserializeSmartBatchPlan(JSON.stringify(raw))).toThrow(
        "invalid smart-batch plan",
      );
    }
  });

  it("rejects JSON numbers that round to a different plan version or chain", async () => {
    const { plan } = await compile(`send ${target} --value 4`);
    const raw = serializeSmartBatchPlan(plan);
    for (const invalid of [
      raw.replace('"version":1', '"version":1.00000000000000001'),
      raw.replace('"chainId":1', '"chainId":9007199254740993'),
    ]) {
      expect(invalid).not.toBe(raw);
      expect(() => deserializeSmartBatchPlan(invalid)).toThrow(
        "safe JSON integers",
      );
    }
  });

  it("round-trips JSON plans and rejects dynamic short calldata", async () => {
    const action = await compile(
      `send ${target} --value 4\nexec ${target} "f() returns (uint256)" -> [$x]\nsend ${target} --data 0x12345678 --value $x`,
    );
    expect(
      deserializeSmartBatchPlan(serializeSmartBatchPlan(action.plan)),
    ).toEqual(action.plan);
    await expect(
      compile(
        `exec ${target} "f() returns (uint256)" -> [$x]\nsend ${target} --value $x`,
      ),
    ).rejects.toThrow("short-calldata");
  });

  it("does not leave partial steps after optional compilation error capture", async () => {
    const action = await compile(
      `exec ${target} "f() returns (uint256,bool)" -> [$x [$bad]] =?!> $failed\nexec ${target} "g(uint256)" 7`,
    );
    expect(action.plan.steps).toHaveLength(1);
    expect(action.plan.captures).toHaveLength(0);
    await expect(compile(`exec ${target} "f()" $> $hash`)).rejects.toThrow(
      "receipt-dependent",
    );
  });

  it("allows refusal captures and rolls a matched required one back", async () => {
    const evm = new Interpreter(tag.registry, { account, chainId: 1 });
    const [action] = await evm.interpret(
      `batch !(\nexec ${target} "f() returns (uint256,bool)" -> [$x [$bad]] =!> $failed\nexec ${target} "g(uint256)" 7\n)`,
    );
    const plan = (action as SmartBatchAction).plan;
    expect(plan.steps).toHaveLength(1);
    expect(plan.captures).toHaveLength(0);
    expect(String(evm.getBinding("$failed", BindingsSpace.USER))).toBe("true");

    await expect(compile(`exec ${target} "f()" =!> $failed`)).rejects.toThrow(
      "expected the line to refuse, but it succeeded",
    );
  });

  it("points revert captures at @reverts!", async () => {
    await expect(compile(`exec ${target} "f()" -!> Failure()`)).rejects.toThrow(
      "revert captures cannot observe a revert inside a smart batch; assert it instead: assert @reverts!(<target>::!{<signature>} -!> Name())",
    );
    await expect(
      compile(`exec ${target} "f()" -?!> Failure()`),
    ).rejects.toThrow(
      "revert captures cannot catch a revert inside a smart batch; branch on it instead: if @reverts!(<target>::!{<signature>} -!> Name()) ( … )",
    );
    await expect(
      compile(`exec ${target} "f()" -> [$x] $*> $txs`),
    ).rejects.toThrow(
      "inner receipt-dependent captures are unsupported in a smart batch; capture the outer command instead",
    );
  });

  it("takes a variable of the batch wherever a live value can be given", async () => {
    for (const line of [
      `exec ${target} "g(uint256)" ${target}::!{add(uint256)(uint256) $x!}`,
      `exec ${target} "h(bytes)" @abi.encode!("uint256" $x!)`,
      `exec ${target} "h(bytes)" @abi.encode!("uint256[]" [$x! 1])`,
      `exec ${target} "h(bytes)" @abi.encode!("uint256[]" [$k $x!])`,
      `exec ${target} "h(bytes)" @abi.encodePacked!("uint256" $x!)`,
      `exec ${target} "g(uint256)" ${target}::!{sum(uint256[])(uint256) [$k $x!]}`,
      `send ${target} --data @abi.encodeCall!("g(uint256)" $x!)`,
    ]) {
      const action = await compile(
        `set $k 3\nset $x! ${target}::!{n()(uint256)}\n${line}`,
      );
      expect(action.plan.steps.length).toBeGreaterThan(0);
    }
  });

  it("checks an integer of the other sign when it runs, inside a call too", async () => {
    const action = await compile(
      `exec ${target} "g(uint256)" ${target}::!{add(uint256)(uint256) ${target}::!{neg()(int256)}}`,
    );
    expect(action.plan.steps).toHaveLength(1);
  });

  it("says when an assertion is decided before it reads anything", async () => {
    await expect(
      compile(`assert @bool!(1 == 1 or ${target}::!{ok()(bool)})`),
    ).rejects.toThrow("would check nothing");
  });
});
