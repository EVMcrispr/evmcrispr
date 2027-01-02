import { expect, it } from "bun:test";
import type { PublicClient } from "viem";
import { concatHex, pad, toEventSelector, zeroAddress } from "viem";
import {
  type ComposableExecution,
  fixedCall,
  PARAM_TYPE,
  rawParam,
  targetParam,
  wordParam,
} from "../../src/onchain/erc8211";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
} from "../../src/onchain/smart";
import {
  checkSmartAccountReceipt,
  verifySmartDeployment,
} from "../../src/onchain/smart-execution";
import type { SmartBatchPlan } from "../../src/onchain/smart-types";

const account = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const entryPoint = "0x3333333333333333333333333333333333333333";
it("only recovers literal calls from correctly routed and sized inputs", () => {
  const target = targetParam(account);
  const value = { ...wordParam(42n), paramType: PARAM_TYPE.Value };
  const data = rawParam("0x0123");
  const call: ComposableExecution = {
    functionSig: "0xaabbccdd",
    inputParams: [target, value, data],
    outputParams: [],
  };
  expect(fixedCall(call)).toEqual({
    to: account,
    value: 42n,
    data: "0xaabbccdd0123",
  });
  for (const inputParams of [
    [{ ...target, paramType: PARAM_TYPE.Value }, value, data],
    [target, { ...value, paramType: PARAM_TYPE.Target }, data],
    [targetParam(account), { ...value, paramData: "0x01" as const }, data],
    [{ ...target, paramData: pad("0x01", { dir: "right" }) }, value, data],
    [target, value, target],
    [target, value, rawParam("0x123")],
  ])
    expect(fixedCall({ ...call, inputParams })).toBeUndefined();
  expect(fixedCall({ ...call, functionSig: "0xaabb" })).toBeUndefined();
});

const plan = {
  account,
  chainId: 1,
  version: 1,
  executor: COMPOSABLE_EXECUTOR_ADDRESS,
  storage: COMPOSABLE_STORAGE_ADDRESS,
  steps: [],
  dependencies: [],
} as unknown as SmartBatchPlan;
const operation = (
  sender: typeof account | typeof other,
  success: boolean,
) => ({
  address: entryPoint,
  topics: [
    toEventSelector(
      "UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)",
    ),
    pad("0x01"),
    pad(sender),
    pad(zeroAddress),
  ],
  data: concatHex([
    pad("0x01"),
    pad(success ? "0x01" : "0x00"),
    pad("0x02"),
    pad("0x03"),
  ]),
});

it("distinguishes an undeployed executor from a different implementation", async () => {
  for (const code of [undefined, "0x", "0x1234"]) {
    const client = {
      getChainId: async () => 1,
      getCode: async () => code,
    } as unknown as PublicClient;
    await expect(verifySmartDeployment(client, plan)).rejects.toThrow(
      code === "0x1234" ? "unrecognized smart-batch bytecode" : "not deployed",
    );
  }
});

it("uses the account's own operation and ignores unrelated events", () => {
  const unrelated = { ...operation(account, false), address: other };
  const logs = [unrelated, operation(other, false), operation(account, true)];
  checkSmartAccountReceipt(plan, entryPoint, { logs });
  checkSmartAccountReceipt(plan, entryPoint, { logs: [unrelated] });
  expect(() =>
    checkSmartAccountReceipt(plan, entryPoint, {
      logs: [...logs, operation(account, false)],
    }),
  ).toThrow("UserOperation reverted");
});

it("does not confirm our operation from another sender's bundle", () => {
  expect(() =>
    checkSmartAccountReceipt(plan, entryPoint, {
      logs: [operation(other, true)],
    }),
  ).toThrow("no UserOperation");
});

it("does not discard a malformed UserOperation as an unrelated event", () => {
  expect(() =>
    checkSmartAccountReceipt(plan, entryPoint, {
      logs: [{ ...operation(account, false), data: "0x" }],
    }),
  ).toThrow("malformed UserOperation");
});

it("requires an operation when the outer transaction targets the EntryPoint", () => {
  const receipt = { to: entryPoint, logs: [] };
  expect(() => checkSmartAccountReceipt(plan, entryPoint, receipt)).toThrow(
    "no UserOperation",
  );
});
