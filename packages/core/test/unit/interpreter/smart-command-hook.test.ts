import { expect, it } from "bun:test";
import { defineCommand, encodeAction, passOn } from "@evmcrispr/sdk";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
  getSmartCompileContext,
  type SmartBatchPlan,
} from "@evmcrispr/sdk/onchain";
import { createSmartBatchState } from "@evmcrispr/sdk/onchain/compiler";
import { createEvml, Interpreter, parseScript } from "../../../src";

const account = "0x1111111111111111111111111111111111111111";
it("captures the output of the call a command designates, not of the last one", async () => {
  const evm = new Interpreter(createEvml().registry, { account, chainId: 1 });
  const module = evm.getModule("std")!;
  const node = parseScript("custom 1 -> [$amount]").ast.body[0];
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
