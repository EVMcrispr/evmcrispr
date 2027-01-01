import assert from "node:assert/strict";
import { type Address, getAddress, isAddress, zeroAddress } from "viem";
import type {
  NativeInfo,
  NativeIntent,
} from "../../../accounts/src/native-types";

function amount(value: string) {
  assert(typeof value === "string" && /^[1-9][0-9]{0,77}$/.test(value));
  return BigInt(value);
}
function address(value: Address) {
  assert(
    typeof value === "string" && isAddress(value) && value !== zeroAddress,
  );
  return getAddress(value);
}
function only(object: object, allowed: string[]) {
  assert(Object.keys(object).every((k) => allowed.includes(k)));
}
export function validate(info: NativeInfo, input: NativeIntent): Address[] {
  only(input, [
    "sessionId",
    "account",
    "calls",
    "maxFeeWei",
    "validator",
    "signers",
  ]);
  assert(
    input.sessionId === info.sessionId &&
      address(input.account) === getAddress(info.account),
  );
  const cap = amount(input.maxFeeWei);
  assert(cap <= 10n ** 16n);
  assert(
    Array.isArray(input.calls) &&
      input.calls.length > 0 &&
      input.calls.length <= 8,
  );
  let cost = cap;
  for (const call of input.calls) {
    only(call, ["to", "value"]);
    assert(address(call.to) !== getAddress(info.account));
    cost += amount(call.value);
  }
  assert(cost <= BigInt(info.balance), "Insufficient balance");
  if (input.validator !== undefined) {
    assert(
      info.validator && info.validatorSigner && input.signers === undefined,
    );
    assert(address(input.validator) === getAddress(info.validator));
    return [info.validatorSigner];
  }
  if (info.threshold === 1) assert(input.signers === undefined);
  const selected =
    input.signers === undefined && info.threshold === 1
      ? info.owners
      : input.signers;
  assert(Array.isArray(selected) && selected.length === info.threshold);
  const chosen = selected.map(address);
  assert(new Set(chosen).size === info.threshold);
  assert(
    chosen.every((a) => info.owners.some((owner) => getAddress(owner) === a)),
  );
  return selected;
}
