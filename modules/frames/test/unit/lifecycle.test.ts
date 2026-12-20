import { expect, it } from "bun:test";
import { concatHex, encodeFunctionData, hexToBytes, sliceHex } from "viem";
import * as frames from "../../src";
import { frameAccount8286Abi as abi } from "../../src/contracts/artifacts";

const validator = "0x2222222222222222222222222222222222222222";
const target = "0x3333333333333333333333333333333333333333";
const data = encodeFunctionData({
  abi,
  functionName: "uninstallModule",
  args: [11n, validator, "0x"],
});
it("recognizes canonical type 11 self-calls only and refuses non-empty removal data", () => {
  expect(frames.decodeValidatorChange(data)).toEqual({
    kind: "uninstall",
    validator,
  });
  const add = { kind: "install", validator, initData: "0x1122" } as const;
  const install = encodeFunctionData({
    abi,
    functionName: "installModule",
    args: [11n, validator, "0x1122"],
  });
  expect(frames.encodeValidatorChange(add)).toBe(install);
  expect(frames.decodeValidatorChange(install)).toEqual(add);
  for (const payload of [
    concatHex([data, "0x00"]),
    sliceHex(data, 0, hexToBytes(data).length - 1),
    encodeFunctionData({
      abi,
      functionName: "uninstallModule",
      args: [11n, validator, "0x01"],
    }),
  ])
    expect(() => frames.decodeValidatorChange(payload)).toThrow();
  expect(
    frames.decodeValidatorChange(
      encodeFunctionData({
        abi,
        functionName: "installModule",
        args: [2n, target, "0x"],
      }),
    ),
  ).toBeUndefined();
});
