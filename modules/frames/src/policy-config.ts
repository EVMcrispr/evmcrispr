import {
  type Address,
  encodeAbiParameters,
  getAddress,
  type Hex,
  isAddress,
  keccak256,
  maxUint256,
  parseAbiParameters,
  zeroAddress,
} from "viem";
import { referenceAccountHash, runtimeHash } from "./addresses";
import {
  frameAccount8286HelperRuntime,
  thresholdFrameValidatorDeployedBytecode,
  thresholdFrameValidatorHelperRuntime,
  thresholdFrameValidatorImmutableReferences,
} from "./contracts/artifacts";

export interface ThresholdPolicy {
  threshold: number;
  keys: readonly Hex[];
  targets: readonly Address[];
  maxSpend: bigint;
  maxFee: bigint;
  sponsoredSender: Address;
}

// Reject hidden and inherited fields before projecting EVML actions or host pins.
export function fields(
  input: unknown,
  names: readonly string[],
): asserts input is Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Object.getPrototypeOf(input) !== Object.prototype
  )
    throw Error("Expected plain policy input");
  for (const key of Reflect.ownKeys(input)) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (
      typeof key !== "string" ||
      !names.includes(key) ||
      !descriptor?.enumerable ||
      !("value" in descriptor)
    )
      throw Error("Unexpected or ambiguous policy field");
  }
}

export function list<T>(
  values: readonly T[],
  min: number,
  max: number,
): readonly T[] {
  if (
    !Array.isArray(values) ||
    Object.getPrototypeOf(values) !== Array.prototype ||
    values.length < min ||
    values.length > max ||
    Reflect.ownKeys(values).length !== values.length + 1
  )
    throw Error("Invalid policy list");
  for (let i = 0; i < values.length; i++) {
    const item = Object.getOwnPropertyDescriptor(values, i);
    if (!item?.enumerable || !("value" in item))
      throw Error("Missing or ambiguous policy entry");
  }
  return values;
}

export function address(input: unknown) {
  if (typeof input !== "string" || !isAddress(input) || input === zeroAddress)
    throw Error("Expected nonzero address");
  return getAddress(input);
}

export function keyBytes(input: Hex): Hex {
  if (
    typeof input !== "string" ||
    !/^0x(?:[\da-fA-F]{40}|[\da-fA-F]{72})$/.test(input) ||
    /^0x0+$/.test(input)
  )
    throw Error("Invalid policy key");
  return input.toLowerCase() as Hex;
}

function unique<T>(items: T[]) {
  if (new Set(items).size !== items.length)
    throw Error("Duplicate policy identity");
  return items;
}

function normalize(policy: ThresholdPolicy) {
  fields(policy, [
    "threshold",
    "keys",
    "targets",
    "maxSpend",
    "maxFee",
    "sponsoredSender",
  ]);
  const { threshold, maxSpend, maxFee, sponsoredSender } = policy;
  const keys = unique(list(policy.keys, 1, 8).map(keyBytes));
  const targets = unique(list(policy.targets, 1, 16).map(address));
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > keys.length)
    throw Error("Invalid policy threshold");
  for (const cap of [maxSpend, maxFee])
    if (typeof cap !== "bigint" || cap <= 0n || cap >= maxUint256)
      throw Error("Invalid policy cap");
  const sponsor =
    sponsoredSender === zeroAddress ? zeroAddress : address(sponsoredSender);
  if (targets.includes(sponsor))
    throw Error("Cannot transfer to sponsored sender");
  return {
    threshold,
    keys,
    targets,
    maxSpend,
    maxFee,
    sponsoredSender: sponsor,
  };
}

function encode(p: ThresholdPolicy) {
  return encodeAbiParameters(
    parseAbiParameters("uint8, bytes[], address[], uint256, uint256, address"),
    [p.threshold, p.keys, p.targets, p.maxSpend, p.maxFee, p.sponsoredSender],
  );
}

/** Canonical installation bytes. The account itself is checked by thresholdAccount. */
export function encodeThresholdPolicy(policy: ThresholdPolicy) {
  return encode(normalize(policy));
}

/** Expected runtime and installation pins for a direct, local deployment.
 * Both helper addresses derive from their parent's first CREATE. No state is read. */
export function thresholdAccount(
  account: Address,
  validator: Address,
  policy: ThresholdPolicy,
) {
  account = address(account);
  validator = address(validator);
  const p = normalize(policy);
  if (
    account === validator ||
    account === p.sponsoredSender ||
    p.targets.includes(account)
  )
    throw Error("Conflicting policy roles");
  return {
    account,
    validator,
    route: 0 as const,
    policy: p as ThresholdPolicy,
    config: encode(p),
    accountCodeHash: referenceAccountHash(account),
    accountHelperCodeHash: keccak256(frameAccount8286HelperRuntime),
    validatorCodeHash: runtimeHash(
      validator,
      thresholdFrameValidatorDeployedBytecode,
      thresholdFrameValidatorImmutableReferences,
    ),
    validatorHelperCodeHash: keccak256(thresholdFrameValidatorHelperRuntime),
  };
}
export type ThresholdAccount = ReturnType<typeof thresholdAccount>;

export function checkedAccount(
  pin: ThresholdAccount,
  account: Address,
  sponsoredSender: Address,
) {
  const names: (keyof ThresholdAccount)[] = [
    "account",
    "validator",
    "route",
    "policy",
    "config",
    "accountCodeHash",
    "accountHelperCodeHash",
    "validatorCodeHash",
    "validatorHelperCodeHash",
  ];
  fields(pin, names);
  const expected = thresholdAccount(account, pin.validator, pin.policy);
  for (const name of names) {
    if (name !== "policy" && pin[name] !== expected[name])
      throw Error("Threshold account differs from expected deployment");
  }
  if (expected.policy.sponsoredSender !== sponsoredSender)
    throw Error("Wrong sponsored sender or account role");
  return expected;
}
type Frozen<T> = T extends () => unknown
  ? T
  : T extends object
    ? { readonly [K in keyof T]: Frozen<T[K]> }
    : T;
export function freeze<T>(value: T): Frozen<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value as Frozen<T>;
}
