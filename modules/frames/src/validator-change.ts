import { type CommandExpressionNode, passOn } from "@evmcrispr/sdk";
import {
  type Address,
  decodeFunctionData,
  encodeFunctionData,
  type Hex,
  toFunctionSelector,
} from "viem";
import type Frames from ".";
import { frameAccount8286Abi as abi } from "./contracts/artifacts";
import { gasOption } from "./layout";

export type ValidatorChange =
  | { kind: "install"; validator: Address; initData: Hex }
  | { kind: "uninstall"; validator: Address };

export function encodeValidatorChange(change: ValidatorChange) {
  return encodeFunctionData({
    abi,
    functionName:
      change.kind === "install" ? "installModule" : "uninstallModule",
    args: [
      11n,
      change.validator,
      change.kind === "install" ? change.initData : "0x",
    ],
  });
}

export const moduleSelectors = [
  toFunctionSelector("installModule(uint256,address,bytes)"),
  toFunctionSelector("uninstallModule(uint256,address,bytes)"),
];

/** Recognize inner calls only. Solidity can accept trailing bytes or noncanonical offsets. */
export function decodeValidatorChange(data: Hex): ValidatorChange | undefined {
  if (
    !moduleSelectors.some(
      (selector) => data.slice(0, 10).toLowerCase() === selector,
    )
  )
    return;
  const decoded = decodeFunctionData({ abi, data });
  if (
    decoded.functionName !== "installModule" &&
    decoded.functionName !== "uninstallModule"
  )
    throw Error("Invalid module selector");
  const [id, validator, initData] = decoded.args;
  if (id !== 11n) return;
  const change: ValidatorChange =
    decoded.functionName === "installModule"
      ? { kind: "install", validator, initData }
      : { kind: "uninstall", validator };
  if (encodeValidatorChange(change) !== data.toLowerCase())
    throw Error(
      "Expected canonical validator calldata with empty uninstall data",
    );
  return change;
}

export function validatorCall(
  module: Frames,
  node: CommandExpressionNode,
  change: ValidatorChange,
  gas: unknown,
) {
  const context = module.validatorContext;
  if (!context || context.node !== node)
    throw Error(
      "A validator change must be a standalone command inside a configured frames:tx --account",
    );
  if (node.opts.length > 1) throw Error("Duplicate validator gas option");
  return passOn([
    {
      to: context.account,
      data: encodeValidatorChange(change),
      value: 0n,
      gas: gas === undefined ? undefined : gasOption(gas, "--gas"),
    },
  ]);
}
