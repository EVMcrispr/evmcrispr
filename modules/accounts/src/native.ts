import {
  type Action,
  isBatchedAction,
  isTransactionAction,
} from "@evmcrispr/sdk";
import {
  type Address,
  type Hex,
  isAddress,
  isAddressEqual,
  maxUint256,
  zeroAddress,
} from "viem";
import type { NativeConfig, NativeIntent } from "./native-types";

export function hash(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-f]{64}$/i.test(value);
}
export function address(value: unknown): value is Address {
  return typeof value === "string" && isAddress(value) && value !== zeroAddress;
}
export function quantity(value: string) {
  return (
    typeof value === "string" &&
    /^(0|[1-9]\d{0,77})$/.test(value) &&
    BigInt(value) <= maxUint256
  );
}

export function snapshot({
  format,
  rpcUrl,
  sessionId,
  deployment,
}: NativeConfig): NativeConfig {
  if (
    typeof rpcUrl !== "string" ||
    !/^http:\/\/127\.0\.0\.1(:[1-9]\d{0,4})?\/?$/.test(rpcUrl)
  )
    throw Error("Local Frames requires a literal HTTP loopback endpoint");
  if (
    format !== "native-local" ||
    deployment?.chainId !== 31337 ||
    !hash(deployment.genesisHash) ||
    !hash(sessionId)
  )
    throw Error("Invalid local Frames session");
  new URL(rpcUrl);
  return {
    format,
    rpcUrl,
    sessionId,
    deployment: { chainId: 31337, genesisHash: deployment.genesisHash },
  };
}

export function checkIntent({
  sessionId,
  account,
  calls,
  maxFeeWei,
  signers,
  validator,
}: NativeIntent) {
  if (!hash(sessionId) || !address(account))
    throw Error("Invalid local Frames account or session");
  if (
    !quantity(maxFeeWei) ||
    maxFeeWei === "0" ||
    BigInt(maxFeeWei) > 10n ** 16n
  )
    throw Error(
      "Local Frames requires --max-fee between 1 and 10000000000000000 wei",
    );
  if (!Array.isArray(calls) || !calls.length || calls.length > 8)
    throw Error("Local Frames requires one to eight payments");
  for (const { to, value } of calls)
    if (
      !address(to) ||
      isAddressEqual(to, account) ||
      !quantity(value) ||
      value === "0"
    )
      throw Error(
        "Local Frames requires positive payments to other nonzero addresses",
      );
  if (validator !== undefined && (!address(validator) || signers !== undefined))
    throw Error("Select the installed validator without --signers");
  if (
    signers !== undefined &&
    (!Array.isArray(signers) ||
      signers.length !== 2 ||
      !address(signers[0]) ||
      !address(signers[1]) ||
      isAddressEqual(signers[0], signers[1]))
  )
    throw Error("Select two distinct Safe signers");
}

export function payments(inner: Action[], account: Address) {
  const calls: NativeIntent["calls"] = [];
  for (const action of inner) {
    if (
      isBatchedAction(action) &&
      (action.chainId !== 31337 || !isAddressEqual(action.from, account))
    )
      throw Error("Wrong local Frames batch sender or chain");
    for (const call of isBatchedAction(action) ? action.actions : [action]) {
      if (
        !isTransactionAction(call) ||
        !call.to ||
        (call.from !== undefined && !isAddressEqual(call.from, account)) ||
        (call.chainId !== undefined && call.chainId !== 31337) ||
        (call.data !== undefined && call.data !== "0x") ||
        Object.entries(call).some(
          ([k, v]) =>
            v !== undefined &&
            !["to", "from", "data", "value", "chainId"].includes(k),
        )
      )
        throw Error("Local Frames accepts plain ETH payments only");
      calls.push({ to: call.to, value: String(call.value ?? 0n) });
    }
  }
  return calls;
}
