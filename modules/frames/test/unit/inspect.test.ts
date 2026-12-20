import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  custom,
  encodeAbiParameters,
  padHex,
  parseAbiParameters,
  toFunctionSelector,
} from "viem";
import Frames from "../../src";

const account = "0x1111111111111111111111111111111111111111";
const validator = "0x2222222222222222222222222222222222222222";
it("reports all four modes and checks a requested validator without a wallet or enumeration", async () => {
  const output: string[] = [];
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
            if (method === "eth_getCode") return "0x6000";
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
  const report = JSON.parse(output[0]);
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
