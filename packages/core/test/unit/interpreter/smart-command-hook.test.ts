import { expect, it } from "bun:test";
import {
  BindingsSpace,
  defineCommand,
  encodeAction,
  passOn,
} from "@evmcrispr/sdk";
import { outputAtEnd } from "@evmcrispr/sdk/host";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
  getSmartCompileContext,
  type Live,
  rawParam,
  runtimeValue,
  type SmartBatchPlan,
  smartAbiParameters,
  smartFunctionData,
  smartRawAction,
  toWord,
} from "@evmcrispr/sdk/onchain";
import { createSmartBatchState } from "@evmcrispr/sdk/onchain/compiler";
import { encodeFunctionData, type Hex, parseAbi, zeroAddress } from "viem";
import { createEvml, Interpreter, parseScript } from "../../../src";
import { sentCalls } from "../../../src/clear-signing/details";

const account = "0x1111111111111111111111111111111111111111";
function smartCommand() {
  const evm = new Interpreter(createEvml().registry, { account, chainId: 1 });
  const module = evm.getModule("std")!;
  const node = outputAtEnd(parseScript("custom 1 > $amount").ast.body[0], {
    argDefs: [],
  }).line;
  const plan: SmartBatchPlan = {
    version: 1,
    salt: `0x${"11".repeat(32)}`,
    chainId: 1,
    account,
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
  const context = {
    ...interpreters,
    batchContext: {
      name: "batch",
      smart: true,
      smartState: state,
      hasActions: false,
    },
  };
  return { state, node, module, plan, context };
}

function rawSend(
  encode: (
    module: ReturnType<typeof smartCommand>["module"],
    assets: Live,
  ) => Hex | Live,
) {
  const { node, module, plan, context } = smartCommand();
  const command = defineCommand({
    name: "custom",
    args: [{ name: "raw", type: "any" as const, runtime: true }],
    async run() {
      const assets = runtimeValue(
        rawParam(toWord(7n)),
        { type: "uint256" },
        plan.salt,
      );
      return passOn([smartRawAction(account, encode(module, assets), 3n)]);
    },
  });
  return { plan, run: () => command.run(module, node, context) };
}

it("keeps a known overload's ABI, value and output capture through a raw send", async () => {
  const abi = parseAbi([
    "function deposit()",
    "function deposit(uint256 assets) payable returns (uint256 shares)",
  ]);
  const { plan, run } = rawSend((module, assets) =>
    smartFunctionData(module, { abi, functionName: "deposit", args: [assets] }),
  );
  await run();
  const [call] = sentCalls({
    type: "smartBatch",
    from: account,
    chainId: 1,
    plan: structuredClone(plan),
  });
  expect(call).toMatchObject({
    to: account,
    value: 3n,
    abi: abi[1],
    data: encodeFunctionData({ abi, functionName: "deposit", args: [7n] }),
  });
  expect(plan.captures).toEqual([
    { name: "amount", type: abi[1].outputs[0], step: 0, word: 0 },
  ]);
});

it("refuses ambiguous smart overloads before appending", async () => {
  const abi = parseAbi([
    "function deposit(uint256)",
    "function deposit(uint128)",
  ]);
  const { plan, run } = rawSend((module, assets) =>
    smartFunctionData(module, { abi, functionName: "deposit", args: [assets] }),
  );
  await expect(run()).rejects.toThrow("overloaded");
  expect(plan.steps).toHaveLength(0);
  expect(plan.captures).toHaveLength(0);
});

it("rejects extra live values in nested ABI parameters before adding a step", async () => {
  const { plan, run } = rawSend((module, extra) =>
    smartAbiParameters(module, [{ type: "uint256" }], [1n, extra]),
  );
  await expect(run()).rejects.toThrow(
    "ABI parameter list expects 1 argument, got 2",
  );
  expect(plan.steps).toHaveLength(0);
  expect(plan.captures).toHaveLength(0);
});

it("refuses ambiguous and invalid primary call indices before adding steps", async () => {
  for (const primaryCall of [undefined, -3, 2, NaN, 0.5]) {
    const { state, node, module, plan } = smartCommand();
    const actions = [1, 2].map(() =>
      encodeAction(account, "deposit() returns (uint256)", []),
    );
    await expect(
      state.append(module, node, { actions, primaryCall }),
    ).rejects.toThrow(/primary/);
    expect(plan.steps).toHaveLength(0);
    expect(plan.captures).toHaveLength(0);
  }
});

it("does not keep earlier actions or captures if the next call targets a different chain", async () => {
  const { state, node, module, plan } = smartCommand();
  await expect(
    state.append(module, node, {
      actions: [
        encodeAction(account, "deposit() returns (uint256)", []),
        { to: account, chainId: 100 },
      ],
      primaryCall: 0,
    }),
  ).rejects.toThrow("cannot span chains");
  expect(plan.steps).toHaveLength(0);
  expect(plan.captures).toHaveLength(0);
});

it("resolves a negative primary index from the end of the command", async () => {
  const { state, node, module, plan } = smartCommand();
  await state.append(module, node, {
    actions: [
      { to: account, data: "0x" },
      encodeAction(account, "deposit() returns (uint256)", []),
    ],
    primaryCall: -1,
  });
  expect(plan.captures).toEqual([
    { name: "amount", type: { type: "uint256" }, step: 1, word: 0 },
  ]);
});

it("does not keep earlier actions when a typed capture targets the zero address", async () => {
  const { state, node, module, plan } = smartCommand();
  await expect(
    state.append(module, node, {
      actions: [
        { to: account, data: "0x" },
        encodeAction(zeroAddress, "deposit() returns (uint256)", []),
      ],
      primaryCall: 1,
    }),
  ).rejects.toThrow("zero address");
  expect(plan.steps).toHaveLength(0);
  expect(plan.captures).toHaveLength(0);
});

it("preserves earlier bindings and the local route after a later action fails", async () => {
  const { state, node, module, plan } = smartCommand();
  const deposit = () =>
    encodeAction(account, "deposit() returns (uint256)", []);
  await state.append(module, node, { actions: [deposit()] });
  const amount = () =>
    module.bindingsManager.getBindingValue("$amount", BindingsSpace.USER);
  const previous = amount();
  expect(previous).toBeDefined();
  const before = structuredClone(plan);
  await expect(
    state.append(module, node, {
      actions: [Object.assign(deposit(), { crossChain: true }), { data: "0x" }],
      primaryCall: 0,
    }),
  ).rejects.toThrow("plain CREATE");
  expect(amount()).toBe(previous);
  expect(plan).toEqual(before);
});

it("publishes no bindings or storage writes for a malformed nested capture", async () => {
  const { state, node, module, plan } = smartCommand();
  await state.append(module, node, {
    actions: [encodeAction(account, "deposit() returns (uint256,uint256)", [])],
  });
  const before = structuredClone(plan);
  expect(() => state.capture(module, ["other", ["bad"]], 0)).toThrow(
    "static tuple or array",
  );
  expect(module.bindingsManager.hasBinding("$other", BindingsSpace.USER)).toBe(
    false,
  );
  expect(plan).toEqual(before);
});

it("rejects a return capture on a short raw send before publishing the call", async () => {
  const { state, node, module, plan } = smartCommand();
  await expect(
    state.append(module, node, {
      actions: [{ to: account, data: "0x1234" }],
    }),
  ).rejects.toThrow("return capture requires a typed CALL");
  expect(plan.steps).toHaveLength(0);
  expect(plan.captures).toHaveLength(0);
});

it("refuses a negative raw call value before it can become an unsigned word", async () => {
  const { state, node, module, plan } = smartCommand();
  await expect(
    state.append(module, node, {
      actions: [
        encodeAction(account, "deposit() returns (uint256)", []),
        { to: account, data: "0x12345678", value: -1n },
      ],
      primaryCall: 0,
    }),
  ).rejects.toThrow("uint256");
  expect(plan.steps).toHaveLength(0);
  expect(plan.captures).toHaveLength(0);
});

it("captures the output of the call a command designates, not of the last one", async () => {
  const { state, node, module, plan, context } = smartCommand();
  const config = {
    name: "custom",
    args: [{ name: "raw", type: "any" as const, runtime: true }],
    primaryCall: 0,
    async run() {
      expect(
        getSmartCompileContext(module)?.interpreters.batchContext?.smartState,
      ).toBe(state);
      return passOn([
        encodeAction(account, "deposit() returns (uint256)", []),
        encodeAction(account, "approve(address,uint256)", [account, 1n]),
      ]);
    },
  };
  await defineCommand(config).run(module, node, context);
  expect(getSmartCompileContext(module)).toBeUndefined();
  expect(plan.captures).toEqual([
    { name: "amount", type: { type: "uint256" }, step: 0, word: 0 },
  ]);
  const incompatible = defineCommand({
    ...config,
    batchable: () => "disabled mode",
  });
  await expect(
    incompatible.run(module, parseScript("custom 1").ast.body[0], context),
  ).rejects.toThrow("disabled mode");
});
