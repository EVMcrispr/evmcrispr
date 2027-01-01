import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  custom,
  encodeAbiParameters,
  keccak256,
  padHex,
  parseAbiParameters,
  toFunctionSelector,
} from "viem";
import Frames from "../../src";

const account = "0x1111111111111111111111111111111111111111";
const validator = "0x2222222222222222222222222222222222222222";
async function inspect(code: unknown = "0x6000", targetCode = "0x6000") {
  const output: string[] = [];
  let accountReads = 0;
  const interpreter = new Interpreter(createEvml().use(Frames).registry, {
    chainId: 1,
    onOutput: (s) => output.push(s),
    transports: {
      1: custom(
        {
          async request({ method, params }) {
            if (method === "eth_chainId") return "0x1";
            if (method === "eth_blockNumber") return "0x42";
            if (params.at(-1) !== "0x42") throw Error("unpinned");
            if (method === "eth_getCode") {
              if (params[0] !== account) return targetCode;
              if (++accountReads > 1)
                throw Error("duplicate account code read");
              return code;
            }
            if (method === "eth_getBalance") return "0x20000000000001";
            if (method !== "eth_call") throw Error(method);
            const data = params[0].data;
            if (data === toFunctionSelector("accountId()"))
              return encodeAbiParameters(
                [{ type: "string" }],
                ["fixture.8286"],
              );
            if (data === toFunctionSelector("executionRoute()"))
              return padHex("0x01");
            if (
              data ===
              toFunctionSelector("supportsModule(uint256)") +
                padHex("0x0b").slice(2)
            )
              return padHex("0x01");
            if (
              data ===
              toFunctionSelector("supportsApprovalMode(uint8)") +
                padHex("0x03").slice(2)
            )
              return padHex("0x01");
            if (
              data ===
              toFunctionSelector("isModuleInstalled(uint256,address,bytes)") +
                encodeAbiParameters(
                  parseAbiParameters("uint256,address,bytes"),
                  [11n, validator, "0x"],
                ).slice(2)
            )
              return padHex("0x01");
            if (
              data.startsWith(
                toFunctionSelector("supportsExecutionMode(bytes32)"),
              )
            )
              return padHex(
                ["0201", "0300", "0000"].includes(data.slice(10, 14))
                  ? "0x01"
                  : "0x00",
              );
            return "0x";
          },
        },
        { retryCount: 0 },
      ),
    },
  });
  expect(
    await interpreter.interpret(
      `load frames\nprint @frames:inspect(${account} ${validator})`,
    ),
  ).toEqual([]);
  return JSON.parse(output[0]);
}

it("reports all four modes and checks a requested validator without a wallet or enumeration", async () => {
  const report = await inspect();
  expect(report).toMatchObject({
    address: account,
    chainId: 1,
    blockNumber: "66",
    accountId: "fixture.8286",
    executionRoute: 1,
    supportsModule11: true,
    supportsApprovalMode3: true,
    modes: {
      single: true,
      singleAtomic: false,
      batch: false,
      batchAtomic: true,
    },
    revertingSingle: true,
    enumerationComplete: false,
    requestedValidator: validator,
    validators: [{ address: validator, context: "0x", installed: true }],
  });
  expect(report.ready).toBeUndefined();
});

it("keeps spoofable claims separate from observed authority", async () => {
  const report = await inspect();
  expect(report.migration).toMatchObject({
    protocol: { kind: "contract", originalKey: "not-applicable" },
    account: {
      reference: false,
      executorCount: null,
      classical: "unknown",
      recovery: "unknown",
    },
    balanceWei: "9007199254740993",
    relay: "unknown",
    application: "unknown",
    erc1271: "unknown",
    permit: "unknown",
    automaticRetry: false,
  });
  expect(report.migration.account.validators[0].scheme).toBeNull();
});

for (const [prefix, kind, originalKey] of [
  ["ef0100", "eip7702", "enabled"],
  ["ef0101", "eip7851-candidate", "unknown"],
]) {
  it(`reads the ${kind} destination without trusting its runtime`, async () => {
    const report = await inspect(`0x${prefix}${validator.slice(2)}`);
    expect(report.migration?.protocol).toMatchObject({
      kind,
      target: validator,
      targetCodeHash: keccak256("0x6000"),
      originalKey,
      eip7851: "unverified",
      eip8151: "unverified",
    });
    expect(report.migration.account.reference).toBe(false);
  });
}

it("reports a missing delegation destination without ignoring the original key", async () => {
  const report = await inspect(`0xef0100${validator.slice(2)}`, "0x");
  expect(report.migration?.protocol).toMatchObject({
    target: validator,
    targetCodeHash: null,
    originalKey: "enabled",
  });
});

for (const code of [
  null,
  "0xef0100",
  "0xef0102",
  "0xzzz",
  "0xef01010",
  `0Xef0100${validator.slice(2)}`,
  `0xef0100${validator.slice(2)}00`,
]) {
  it(`does not infer protocol authority from ambiguous code ${code}`, async () => {
    expect((await inspect(code)).migration?.protocol).toMatchObject({
      kind: "unknown",
      originalKey: "unknown",
      target: null,
    });
  });
}

it("uses the same observation for a self delegation", async () => {
  const code = `0xef0100${account.slice(2)}` as const;
  const report = await inspect(code);
  expect(report.migration.protocol.targetCodeHash).toBe(keccak256(code));
});
