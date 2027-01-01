import type { Hex } from "viem";
import {
  concatHex,
  encodeFunctionData,
  encodePacked,
  getAddress,
  numberToHex,
  parseAbi,
} from "viem";
import type { Address } from "../types";
import { checkedRange } from "../utils/checkedArithmetic";

/**
 * TypeScript mirror of the ERC-8211 (Smart Batching) wire format the v2
 * Assertions core judges: input parameters (`InputParam`) resolved by
 * fetchers and validated against inline constraints, batched into
 * `ComposableExecution` entries. Byte-for-byte the standard encoding —
 * batches built here decode in any ERC-8211 implementation.
 */

// ---------------------------------------------------------------------------
//  Wire-format enums (ABI-encoded as uint8)
// ---------------------------------------------------------------------------

/** Where a resolved input parameter is routed (InputParamType). */
export const PARAM_TYPE = { Target: 0, Value: 1, CallData: 2 } as const;

/** How an input parameter's value is obtained (InputParamFetcherType). */
export const FETCHER_TYPE = { RawBytes: 0, StaticCall: 1, Balance: 2 } as const;

/** Unsigned predicate helpers (a subset of the reference ConstraintType).
 *  Constraint i checks resolved word i. One scalar uses one constraint;
 *  use IN for a range. The wire also supports signed kinds (4/5/8), OR (6)
 *  and SKIP (7), represented through Constraint.constraintType. */
export const CONSTRAINT_TYPE = { Eq: 0, Gte: 1, Lte: 2, In: 3 } as const;
export type ConstraintTypeName = keyof typeof CONSTRAINT_TYPE;

// ---------------------------------------------------------------------------
//  Wire-format structs (as viem-friendly objects)
// ---------------------------------------------------------------------------

/** An inline predicate attached to an input parameter. */
export interface Constraint {
  constraintType: number;
  referenceData: Hex;
}

/** A single runtime-resolved parameter: fetcher + inline constraints. */
export interface InputParam {
  paramType: number;
  fetcherType: number;
  paramData: Hex;
  constraints: Constraint[];
}

/** One executor entry. The view-only assertions judge uses no outputs. */
export interface ComposableExecution {
  functionSig: Hex;
  inputParams: InputParam[];
  outputParams: OutputParam[];
}

export const OUTPUT_FETCHER_TYPE = { ExecResult: 0, StaticCall: 1 } as const;
export interface OutputParam {
  fetcherType: number;
  paramData: Hex;
}

export const COMPOSABLE_EXECUTOR_ABI = parseAbi([
  "struct Constraint { uint8 constraintType; bytes referenceData; }",
  "struct InputParam { uint8 paramType; uint8 fetcherType; bytes paramData; Constraint[] constraints; }",
  "struct OutputParam { uint8 fetcherType; bytes paramData; }",
  "struct ComposableExecution { bytes4 functionSig; InputParam[] inputParams; OutputParam[] outputParams; }",
  "function executeComposableCall(ComposableExecution[] executions)",
  "function executeComposableDelegateCall(ComposableExecution[] executions)",
]);

export function encodeComposable(
  executions: ComposableExecution[],
  route: "executor" | "delegatecall",
): Hex {
  return encodeFunctionData({
    abi: COMPOSABLE_EXECUTOR_ABI,
    functionName:
      route === "executor"
        ? "executeComposableCall"
        : "executeComposableDelegateCall",
    args: [executions],
  });
}

// ---------------------------------------------------------------------------
//  ABI
// ---------------------------------------------------------------------------

/** ABI of the Assertions core v2 (the batch judge + the shorthand). */
export const ASSERTIONS_ABI = parseAbi([
  "struct Constraint { uint8 constraintType; bytes referenceData; }",
  "struct InputParam { uint8 paramType; uint8 fetcherType; bytes paramData; Constraint[] constraints; }",
  "struct OutputParam { uint8 fetcherType; bytes paramData; }",
  "struct ComposableExecution { bytes4 functionSig; InputParam[] inputParams; OutputParam[] outputParams; }",
  "function assertParam(InputParam param) view",
  "function assertParam(InputParam param, string message) view",
  "function assertBatch(ComposableExecution[] executions) view",
  "function assertBatch(ComposableExecution[] executions, string message) view",
]);

// ---------------------------------------------------------------------------
//  Constructors
// ---------------------------------------------------------------------------

/** A value as its raw 32-byte word (negatives as two's complement). One that
 *  does not fit is refused: a number has no size limit before this point. */
export function toWord(value: bigint): Hex {
  return numberToHex(BigInt.asUintN(256, checkedRange(value, value < 0n)), {
    size: 32,
  });
}

/** A CALL_DATA RAW_BYTES parameter carrying literal bytes. */
export function rawParam(
  data: Hex,
  constraints: Constraint[] = [],
): InputParam {
  return {
    paramType: PARAM_TYPE.CallData,
    fetcherType: FETCHER_TYPE.RawBytes,
    paramData: data,
    constraints,
  };
}

/** A RAW_BYTES parameter carrying a literal 32-byte word. */
export function wordParam(
  value: bigint,
  constraints: Constraint[] = [],
): InputParam {
  return rawParam(toWord(value), constraints);
}

/** A CALL_DATA STATIC_CALL parameter: the raw returndata of
 *  `staticcall(target, data)` is the value. */
export function staticCallParam(
  target: Address,
  data: Hex,
  constraints: Constraint[] = [],
): InputParam {
  return {
    paramType: PARAM_TYPE.CallData,
    fetcherType: FETCHER_TYPE.StaticCall,
    paramData: encodeStaticCallData(target, data),
    constraints,
  };
}

/** The STATIC_CALL fetcher's paramData: abi.encode(target, data). */
export function encodeStaticCallData(target: Address, data: Hex): Hex {
  // abi.encode(address, bytes), hand-rolled — byte-identical to viem's
  // encoder, kept explicit so the layout is auditable in one place.
  const len = (data.length - 2) / 2;
  const padded = (data + "00".repeat((32 - (len % 32)) % 32)) as Hex;
  return `0x${toWord(BigInt(target)).slice(2)}${toWord(64n).slice(2)}${toWord(
    BigInt(len),
  ).slice(2)}${padded.slice(2)}`;
}

/** A CALL_DATA BALANCE parameter: native balance when `token` is the zero
 *  address, IERC20(token).balanceOf(account) otherwise. */
export function balanceParam(
  token: Address,
  account: Address,
  constraints: Constraint[] = [],
): InputParam {
  return {
    paramType: PARAM_TYPE.CallData,
    fetcherType: FETCHER_TYPE.Balance,
    paramData: encodePacked(["address", "address"], [token, account]),
    constraints,
  };
}

/** A TARGET RAW_BYTES parameter routing a literal address. */
export function targetParam(target: Address): InputParam {
  return {
    paramType: PARAM_TYPE.Target,
    fetcherType: FETCHER_TYPE.RawBytes,
    paramData: toWord(BigInt(target)),
    constraints: [],
  };
}

/** Recover each literal independently. A live operand doesn't make the
 * other fields of the call unknown. Snapshots have no target. */
export function fixedCallFields(execution: ComposableExecution | undefined) {
  if (!execution || !Array.isArray(execution.inputParams)) return;
  const { functionSig, inputParams } = execution;
  const [target, value, ...data] = inputParams;
  if (
    target?.paramType !== PARAM_TYPE.Target ||
    value?.paramType !== PARAM_TYPE.Value ||
    typeof functionSig !== "string" ||
    !/^0x[0-9a-fA-F]{8}$/.test(functionSig) ||
    data.some((param) => param?.paramType !== PARAM_TYPE.CallData) ||
    inputParams.some(
      (param) =>
        !Object.values(FETCHER_TYPE).some(
          (type) => type === param.fetcherType,
        ) ||
        typeof param.paramData !== "string" ||
        !/^0x[0-9a-fA-F]*$/.test(param.paramData) ||
        param.paramData.length % 2 !== 0,
    )
  )
    return;
  const literal = (p: InputParam) => p.fetcherType === FETCHER_TYPE.RawBytes;
  if (
    (literal(target) && !/^0x0{24}[0-9a-fA-F]{40}$/.test(target.paramData)) ||
    (literal(value) && value.paramData.length !== 66)
  )
    return;
  return {
    to: literal(target) ? getAddress(`0x${target.paramData.slice(-40)}`) : null,
    value: literal(value) ? BigInt(value.paramData) : null,
    selector: functionSig,
    // Keep literal fragments separate. A live read can return more than
    // one word, so these positions are inputs, not byte offsets.
    fragments: data.map((param) => (literal(param) ? param.paramData : null)),
    data: data.every(literal)
      ? concatHex([functionSig, ...data.map((param) => param.paramData)])
      : undefined,
  };
}

/** Recover the complete CALL only when no on-chain read is needed. */
export function fixedCall(execution: ComposableExecution | undefined) {
  const fields = fixedCallFields(execution);
  if (!fields) return;
  const { to, value, data } = fields;
  if (to && value !== null && data) return { to, value, data };
}

/** An EQ / GTE / LTE constraint over a 32-byte word. */
export function constraint(
  type: ConstraintTypeName,
  word: bigint | Hex,
): Constraint {
  return {
    constraintType: CONSTRAINT_TYPE[type],
    referenceData: typeof word === "bigint" ? toWord(word) : word,
  };
}

/** An inclusive IN [lower, upper] range constraint (unsigned bounds). */
export function inConstraint(lower: bigint, upper: bigint): Constraint {
  return {
    constraintType: CONSTRAINT_TYPE.In,
    referenceData: `0x${toWord(lower).slice(2)}${toWord(upper).slice(2)}`,
  };
}

// ---------------------------------------------------------------------------
//  Calldata builders (emitted actions)
// ---------------------------------------------------------------------------

function abiItem(name: string, argCount: number) {
  const item = ASSERTIONS_ABI.find(
    (f) =>
      f.type === "function" && f.name === name && f.inputs.length === argCount,
  );
  if (!item) throw new Error(`missing ABI item ${name}/${argCount}`);
  return item;
}

/** Calldata for `assertParam(param[, message])` — the message overload is
 *  used only when a message is provided. */
export function encodeAssertParam(param: InputParam, message = ""): Hex {
  return message === ""
    ? encodeFunctionData({
        abi: [abiItem("assertParam", 1)],
        functionName: "assertParam",
        args: [param],
      } as unknown as Parameters<typeof encodeFunctionData>[0])
    : encodeFunctionData({
        abi: [abiItem("assertParam", 2)],
        functionName: "assertParam",
        args: [param, message],
      } as unknown as Parameters<typeof encodeFunctionData>[0]);
}
