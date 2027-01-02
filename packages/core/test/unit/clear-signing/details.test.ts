import { describe, expect, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import { encodeAction } from "@evmcrispr/sdk";
import type { Entry, SmartBatchAction } from "@evmcrispr/sdk/host";
import { rawParam, toWord } from "@evmcrispr/sdk/onchain";
import { parseAbi } from "viem";
import {
  abiDetails,
  actionDetails,
  type SentCall,
  sentCalls,
  withSignatures,
} from "../../../src/clear-signing/details";
import { clearSigningCopy } from "../../../src/clear-signing/registry";
import type {
  ClearSigningCopy,
  NameSource,
} from "../../../src/clear-signing/types";
import { ACCOUNT, runTasks } from "../interpreter/tasks";

const planRead = (type: "uint256" | "address") => ({
  kind: "runtime-value",
  abiType: { type },
  batchId: "0x01",
  operand: {
    kind: "call",
    cat: type === "address" ? "Address" : "Uint",
    param: rawParam("0x"),
  },
});
const live = planRead("uint256");
const A = "0x2222222222222222222222222222222222222222";
const B = "0x3333333333333333333333333333333333333333";
const AAVE = "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const names: NameSource = {
  token: async (_, address) =>
    address === USDC ? { symbol: "USDC", decimals: 6 } : undefined,
  native: () => ({ symbol: "ETH", decimals: 18 }),
};
// A copy keeps the function it was written with only as its signature.
const repay = {
  ...withSignatures(
    encodeAction(AAVE, "repay(address,uint256,uint256,address)", [
      USDC,
      997_000_000n,
      2n,
      A,
    ]),
  ),
  chainId: 1,
};

describe("What a transaction does", () => {
  it("describes the same selector in either hex case, including trailing bytes", async () => {
    const data = `0x${repay.data!.slice(2).toUpperCase()}CAFE` as const;
    for (const copy of [clearSigningCopy, async () => undefined]) {
      const [original] = await actionDetails(repay, copy, names);
      const [upper] = await actionDetails({ ...repay, data }, copy, names);
      expect(upper).toEqual({
        ...original,
        fields: [...original.fields, ["Data after the arguments", "0xCAFE"]],
      });
    }
  });

  it("still shows the ABI if reading the optional registry fails", async () => {
    const fail = () => {
      throw new Error("offline");
    };
    for (const copy of [fail, async () => fail()]) {
      expect(await actionDetails(repay, copy, names)).toEqual([
        abiDetails(sentCalls(repay)[0], names),
      ]);
    }
  });

  it("is said by its ABI, from the data that is sent", () => {
    const [call] = sentCalls(
      encodeAction(A, "setFee(uint256 fee, address)", [300n, B]),
    );
    expect(abiDetails(call, names)).toEqual({
      title: `setFee(uint256,address) on ${A}`,
      fields: [
        ["fee", "300"],
        ["address", B],
      ],
    });
    // Other data than what it was written with: its function is not known.
    expect(abiDetails({ ...call, data: "0x12345678" }, names).title).toBe(
      `Call a function that is not known on ${A}`,
    );
  });

  it("is said of a transfer, a deployment and an unknown function", () => {
    const said = (call: SentCall) => abiDetails({ chainId: 1, ...call }, names);
    expect(said({ to: A, value: 10n ** 18n, data: "0x" }).title).toBe(
      `Send 1 ETH to ${A}`,
    );
    expect(said({ data: "0x6000" })).toEqual({
      title: "Deploy a contract",
      fields: [["creation code", "2 bytes"]],
    });
    expect(said({ to: A, value: 1n, data: "0x12345678" }).fields).toEqual([
      ["value", "0.000000000000000001 ETH"],
      ["function", "0x12345678"],
      ["data", "0x12345678"],
    ]);
  });

  it("is said by the registry when that describes it, and who does", async () => {
    const [details] = await actionDetails(repay, clearSigningCopy, names);
    expect(details.detail).toContain("in the clear signing registry");
    expect(details.fields.flat()).toContain(`997 USDC (${USDC})`);
    // On another chain the address is of another contract.
    const [other] = await actionDetails(
      { ...repay, chainId: 5 },
      clearSigningCopy,
      names,
    );
    expect(other.title).toContain("repay(address,uint256,uint256,address) on");
    // Nor without the registry, or without the token.
    for (const [copy, tokens] of [
      [async () => undefined, names],
      [clearSigningCopy, { ...names, token: async () => undefined }],
    ] as const)
      expect((await actionDetails(repay, copy, tokens))[0].title).toContain(
        "repay(",
      );
  });

  it("always says what is sent with the call, once", async () => {
    const said = async (field?: object, source = names) => {
      const data = "0x26121ff0"; // f()
      const copy: ClearSigningCopy = {
        version: 1,
        commit: "",
        contracts: { [`1:${A}`]: 0 },
        descriptors: [
          {
            metadata: {},
            formats: {
              [data]: {
                signature: "f()",
                intent: "Claim for free",
                fields: field
                  ? [{ path: "@.value", label: "Pays", ...field }]
                  : [],
              },
            },
          },
        ],
      };
      const [details] = await actionDetails(
        { to: A, data, value: 10n ** 18n, chainId: 1 },
        async () => copy,
        source,
      );
      expect(details.title).toBe("Claim for free");
      return details.fields;
    };
    expect(await said()).toEqual([["value", "1 ETH"]]);
    expect(await said({ format: "amount" })).toEqual([["Pays", "1 ETH"]]);
    // Transaction value has the same wei units as the wallet review.
    expect(
      await said(
        { format: "amount" },
        {
          ...names,
          native: () => ({ symbol: "SIX", decimals: 6 }),
        },
      ),
    ).toEqual([["Pays", "1 SIX"]]);
    // A word in place of the amount does not hide it.
    const params = { threshold: "0x0", message: "nothing" };
    expect(await said({ format: "amount", params })).toEqual([
      ["value", "1 ETH"],
      ["Pays", "nothing"],
    ]);
  });

  it("says a delegatecall is one, and never by the registry", async () => {
    const [details] = await actionDetails(
      { ...repay, operation: 1 },
      clearSigningCopy,
      names,
    );
    expect(details.title).toBe(
      `Delegatecall of repay(address,uint256,uint256,address) on ${AAVE}`,
    );
    expect(details.detail).toBeUndefined();
    const other = { to: A, delegate: true } as const;
    expect(abiDetails({ ...other, data: "0x12345678" }, names).title).toBe(
      `Delegatecall of a function that is not known on ${A}`,
    );
    expect(abiDetails({ ...other, data: "0x" }, names).title).toBe(
      `Delegatecall to ${A}, without data`,
    );
  });

  it("is said of each call of a batch, and keeps its functions when copied", async () => {
    const batch: Action = {
      type: "batched",
      chainId: 1,
      from: B,
      actions: [
        repay,
        encodeAction(A, "f((uint256 x,bool)[] list)", [[[1n, true]]]),
      ],
    };
    const copied = structuredClone(withSignatures(batch));
    const said = await actionDetails(copied, clearSigningCopy, names);
    expect(said).toHaveLength(2);
    expect(said[1].fields).toEqual([["list", "[[x: 1, true]]"]]);
  });

  it("shows a value that is known only when it runs as that", () => {
    const abi = {
      type: "function",
      name: "f",
      inputs: [{ type: "uint256", name: "x" }],
      outputs: [],
      stateMutability: "nonpayable",
    } as const;
    expect(abiDetails({ to: null, abi, live: [live] }, names)).toEqual({
      title: "f(uint256) on a contract known when it runs",
      fields: [["x", "a value known when it runs"]],
    });
  });

  it("is said of each call of a smart batch", () => {
    const step = (args: unknown[], target: unknown = A) => ({
      kind: "composable",
      label: "",
      call: {
        target,
        abi: parseAbi(["function f(uint256 x)"])[0],
        args,
        value: 0n,
      },
    });
    const calls = sentCalls({
      type: "smartBatch",
      plan: {
        chainId: 1,
        account: ACCOUNT,
        steps: [step([1n]), step([live]), step([1n], planRead("address"))],
      },
    } as unknown as Action);
    expect(calls.map((call) => abiDetails(call, names))).toEqual([
      { title: `f(uint256) on ${A}`, fields: [["x", "1"]] },
      {
        title: `f(uint256) on ${A}`,
        fields: [["x", "a value known when it runs"]],
      },
      {
        title: "f(uint256) on a contract known when it runs",
        fields: [["x", "1"]],
      },
    ]);
  });

  it("shows the selector and marks live calldata in a smart send", async () => {
    const run = runTasks(
      {},
      `batch !(
        send @me --data @abi.encodeCall!("transfer(address,uint256)" @me @me::!{totalSupply()(uint256)}) --value 1e18
      )`,
      { details: true },
    );
    await run.done;
    expect(run.all.find((entry) => entry.describes)).toMatchObject({
      title: `Call a function that is not known on ${ACCOUNT}`,
      fields: [
        ["value", "1 ETH"],
        ["function", "0xa9059cbb"],
        ["data", "a value known when it runs"],
      ],
    });
    // A selector alone is not complete calldata for the registry to decode.
    expect(sentCalls(run.sent[0])[0].data).toBeUndefined();
  });

  it("uses the encoded address, value and selector even with live calldata", async () => {
    const run = runTasks(
      {},
      `batch !(
        send ${A} --data @abi.encodeCall!("transfer(address,uint256)" @me @me::!{totalSupply()(uint256)}) --value 12
      )`,
    );
    await run.done;
    const action = structuredClone(run.sent[0]) as SmartBatchAction;
    const [step] = action.plan.steps;
    if (step.kind !== "composable") throw Error("expected a composable send");
    // The plan's descriptive copy is stale. The executor receives the wire inputs.
    step.execution.inputParams[0].paramData = toWord(BigInt(B));
    step.execution.inputParams[1].paramData = toWord(34n);
    step.execution.functionSig = "0x12345678";
    const [call] = sentCalls(action);
    expect(call).toMatchObject({ to: B, value: 34n, selector: "0x12345678" });
    expect(call.data).toBeUndefined();
  });

  it("uses the encoded bytes even when only the recipient is live", async () => {
    const run = runTasks(
      {},
      `batch !(
        send @me::!{owner()(address)} --data 0x12345678ff
      )`,
    );
    await run.done;
    const action = structuredClone(run.sent[0]) as SmartBatchAction;
    const [step] = action.plan.steps;
    if (step.kind !== "composable") throw Error("expected a composable send");
    step.execution.inputParams[2].paramData = "0x88";
    expect(sentCalls(action)).toMatchObject([
      { to: null, value: 0n, data: "0x1234567888" },
    ]);
  });

  it("keeps raw sends with their exact bytes and value in a smart batch", async () => {
    const run = runTasks(
      {},
      `batch !(
      send ${A} --value 99 --data 0x1234567888
      send ${B} --data 0x12345678
    )`,
    );
    await run.done;
    expect(sentCalls(structuredClone(run.sent[0]))).toMatchObject([
      { to: A, value: 99n, data: "0x1234567888" },
      { to: B, value: 0n, data: "0x12345678" },
    ]);
  });

  it("uses the ABI to present fixed numbers beside a live argument", async () => {
    const run = runTasks(
      {},
      `batch !(
      exec @me "f(string,bytes32,uint256)" @num(3 / 2) 12 @me::!{totalSupply()(uint256)}
    )`,
    );
    await run.done;
    const details = abiDetails(
      sentCalls(structuredClone(run.sent[0]))[0],
      names,
    );
    expect(details?.fields).toContainEqual(["string", "1.5"]);
    expect(details?.fields).toContainEqual(["bytes32", toWord(12n)]);
  });

  it("does not infer raw() from a selector match on a live target", async () => {
    const run = runTasks(
      {},
      `batch !(
        send @me::!{owner()(address)} --data 0xc096a632
      )`,
    );
    await run.done;
    expect(abiDetails(sentCalls(run.sent[0])[0], names)).toMatchObject({
      fields: [
        ["function", "0xc096a632"],
        ["data", "0xc096a632"],
      ],
    });
  });

  const entries = async (details: boolean) => {
    const run = runTasks(
      {},
      `exec ${A} "setFee(uint256 fee)" 300\nexec ${A} "g()"`,
      { details },
    );
    await run.done;
    return run.all;
  };

  it("has a box of its own below the command's, only when switched on", async () => {
    const on = await entries(true);
    const ids = [...new Set(on.map((entry) => entry.id))];
    const last = ids.map((id) => on.findLast((entry) => entry.id === id));
    expect(last.map((entry) => entry?.describes ?? false)).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(last[1]).toMatchObject({
      title: `setFee(uint256) on ${A}`,
      fields: [["fee", "300"]],
    });
    const off = await entries(false);
    expect(off.some((entry) => entry.describes)).toBe(false);
    // The boxes of the commands are the same with it and without it.
    const boxes = (all: Entry[]) =>
      all.filter((e) => !e.describes).map(({ id: _, ...rest }) => rest);
    expect(boxes(on)).toEqual(boxes(off));
  });

  it("says of a call in a branch that it may not run", async () => {
    const run = runTasks(
      {},
      `batch !(
        exec ${A} "approve(address,uint256)" ${B} 1
        if @bool!(@me::!{f()(uint256)} > 0) (
          exec ${A} "approve(address,uint256)" ${B} 2
        )
      )`,
    );
    await run.done;
    const calls = sentCalls(run.sent[0]);
    expect(calls.map((call) => call.onlyIf)).toEqual([
      undefined,
      "if its condition holds",
    ]);
    expect(calls[1].data).toBe(
      encodeAction(A, "approve(address,uint256)", [B, 2n]).data,
    );
  });
});
