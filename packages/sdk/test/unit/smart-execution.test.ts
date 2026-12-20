import { describe, expect, it } from "bun:test";
import {
  type Address,
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  zeroAddress,
} from "viem";
import { entryPoint07Abi } from "viem/account-abstraction";
import {
  checkSmartAccountReceipt,
  encodeErc7579Execution,
} from "../../src/onchain/smart-execution";
import type { PlannedCall } from "../../src/onchain/smart-types";

const first = "0x1111111111111111111111111111111111111111";
const second = "0x2222222222222222222222222222222222222222";
const abi = parseAbi(["function execute(bytes32,bytes)"]);

describe("ERC-7579 reverting execution", () => {
  it("packs a single address, full-width value and unpadded calldata", () => {
    const data = encodeErc7579Execution([
      { to: first, value: 257n, data: "0xabcdef" },
    ]);
    expect(decodeFunctionData({ abi, data }).args).toEqual([
      `0x${"00".repeat(32)}`,
      `${first}${"00".repeat(30)}0101abcdef`,
    ]);
  });

  it("keeps batch order and supplies defaults for absent value and calldata", () => {
    const calls = [
      { to: second, data: "0x1234", value: 17n },
      { to: first, operation: 0 },
    ] as const;
    const data = encodeErc7579Execution(calls);
    const [mode, payload] = decodeFunctionData({ abi, data }).args;
    expect(mode).toBe(`0x01${"00".repeat(31)}`);
    const [decoded] = decodeAbiParameters(
      parseAbiParameters("(address,uint256,bytes)[]"),
      payload,
    );
    expect(decoded).toEqual([
      [second, 17n, "0x1234"],
      [first, 0n, "0x"],
    ]);
  });

  it("refuses an empty execution", () => {
    expect(() => encodeErc7579Execution([])).toThrow(/empty/);
  });

  it("refuses a missing destination in a batch", () => {
    expect(() =>
      encodeErc7579Execution([{ to: first }, { data: "0x12" }]),
    ).toThrow(/destination/);
  });

  it("refuses to turn a delegatecall into a call", () => {
    expect(() => encodeErc7579Execution([{ to: first, operation: 1 }])).toThrow(
      /delegatecall/,
    );
  });

  it("refuses to drop a compiler-only call", () => {
    const plannedCall: PlannedCall = {
      target: first,
      abi: parseAbiItem("function run()"),
      args: [],
    };
    expect(() => encodeErc7579Execution([{ to: first, plannedCall }])).toThrow(
      /unlowered/,
    );
  });
});

describe("ERC-4337 operation receipts", () => {
  const account = { account: first } as const;
  const entryPoint = second;
  const expected = `0x${"ab".repeat(32)}` as const;
  const other = `0x${"cd".repeat(32)}` as const;

  function event(userOpHash: Hex, success: boolean, sender: Address = first) {
    return {
      address: entryPoint,
      topics: encodeEventTopics({
        abi: entryPoint07Abi,
        eventName: "UserOperationEvent",
        args: { userOpHash, sender, paymaster: zeroAddress },
      }) as Hex[],
      data: encodeAbiParameters(
        parseAbiParameters("uint256,bool,uint256,uint256"),
        [0n, success, 1n, 1n],
      ),
    };
  }

  it("accepts the expected operation even if the same sender's other operation reverted", () => {
    const receipt = { logs: [event(other, false), event(expected, true)] };
    expect(() =>
      checkSmartAccountReceipt(account, entryPoint, receipt, expected),
    ).not.toThrow();
  });

  it("reports the exact operation's failure even after a success in the same bundle", () => {
    const receipt = { logs: [event(other, true), event(expected, false)] };
    expect(() =>
      checkSmartAccountReceipt(account, entryPoint, receipt, expected),
    ).toThrow(/UserOperation reverted/);
  });

  for (const [reason, receipt] of [
    ["hash mismatch", { logs: [event(other, true)] }],
    ["sender mismatch", { logs: [event(expected, true, zeroAddress)] }],
    [
      "EntryPoint mismatch",
      { logs: [{ ...event(expected, true), address: zeroAddress }] },
    ],
    ["missing logs", {}],
    ["empty logs", { logs: [] }],
    ["malformed event", { logs: [{ ...event(expected, true), data: "0x" }] }],
  ] as const) {
    it(`requires a matching event on ${reason}`, () => {
      expect(() =>
        checkSmartAccountReceipt(account, entryPoint, receipt, expected),
      ).toThrow(/missing.*UserOperationEvent/i);
    });
  }

  it("allows direct wallet receipts without a hash and ignores other senders", () => {
    expect(() =>
      checkSmartAccountReceipt(account, entryPoint, {}),
    ).not.toThrow();
    expect(() =>
      checkSmartAccountReceipt(account, entryPoint, {
        logs: [event(other, false, zeroAddress)],
      }),
    ).not.toThrow();
  });

  it("reports a failed operation for a full inline plan without a hash", () => {
    expect(() =>
      checkSmartAccountReceipt(
        {
          version: 1,
          salt: "0x",
          chainId: 1,
          account: first,
          route: "executor",
          executor: second,
          storage: zeroAddress,
          steps: [],
          captures: [],
          dependencies: [],
        },
        entryPoint,
        { logs: [event(other, false)] },
      ),
    ).toThrow(/UserOperation reverted/);
  });
});
