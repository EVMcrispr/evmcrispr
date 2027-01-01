import type { AbiFunction, AbiParameter, Address, Hex } from "viem";
import type { BindingsManager } from "../BindingsManager";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import type {
  Action,
  CommandExpressionNode,
  DestructureSlot,
  TransactionAction,
} from "../types";
import { BindingsSpace } from "../types";
import type { Data, Value } from "../utils/value";
import type { ComposableExecution, InputParam } from "./erc8211";
import type { CompileCtx, OperatorKind, ReadHints } from "./types";

declare const result: unique symbol;

/** A typed value resolved by the executor, never a JavaScript preview. */
export interface Live<T extends Data = Data> extends ReadHints {
  /** Type witness only. The serialized plan still contains just the source. */
  readonly [result]: T;
  readonly kind: "runtime-value";
  readonly param: InputParam;
  readonly abiType: AbiParameter;
  /** Direct assertion reads have no batch. Only scoped values can enter a plan. */
  readonly batchId: Hex | null;
  /** Producer position, retained for typed plans and review. */
  readonly output?: { step: number; word: number };
}

export function isRuntimeValue(value: unknown): value is Live {
  if (!value || typeof value !== "object") return false;
  const source = value as Partial<Live>;
  return (
    source.kind === "runtime-value" &&
    typeof source.param?.paramData === "string" &&
    typeof source.abiType?.type === "string" &&
    (source.batchId === null || typeof source.batchId === "string")
  );
}

export function isPlanRead(value: unknown): value is PlanRead {
  const read = value as Partial<PlanRead> | null;
  return (
    read?.kind === "runtime-value" &&
    read.operand?.kind === "call" &&
    typeof read.operand.param?.paramData === "string" &&
    typeof read.abiType?.type === "string" &&
    typeof read.batchId === "string"
  );
}

export function hasRuntimeValue(value: unknown): boolean {
  if (isRuntimeValue(value) || isPlanRead(value)) return true;
  if (Array.isArray(value)) return value.some(hasRuntimeValue);
  return (
    !!value &&
    typeof value === "object" &&
    Object.values(value).some(hasRuntimeValue)
  );
}

/** An unencoded call. Consumed during compilation; never sent to a wallet. */
export interface PlannedCall {
  target: Address | Live;
  /** Exact fixed calldata for a call with a dynamic target/value. */
  rawData?: Hex;
  /** Resolved argument bytes following rawData's fixed selector. */
  rawInput?: InputParam;
  abi: AbiFunction;
  args: unknown[];
  value?: bigint | Live;
}

/** Version 1 plan data. The old wire fields exist only at serialization. */
export interface PlanRead {
  kind: "runtime-value";
  batchId: Hex;
  output?: Live["output"];
  abiType: AbiParameter;
  operand: ReadHints & {
    kind: "call";
    cat: OperatorKind;
    param: InputParam;
    abiType?: AbiParameter;
  };
}

/** Serializable ABI values; numeric constants are canonical integer values. */
export type SmartBatchValue =
  | string
  | bigint
  | boolean
  | PlanRead
  | SmartBatchValue[]
  | { [name: string]: SmartBatchValue };
export interface SmartBatchCall {
  target: Address | PlanRead;
  abi: AbiFunction;
  args: SmartBatchValue[];
  value: bigint | PlanRead;
  rawData?: Hex;
  rawInput?: InputParam;
}

export type SmartBatchStep =
  | {
      kind: "composable";
      execution: ComposableExecution;
      /** Retain typed expressions alongside their route-specific wire encoding. */
      call?: SmartBatchCall;
      dynamicFields?: string[];
      /** A snapshotted predicate; false skips the call and its input reads. */
      condition?: PlanRead;
      /** When the call is made, if its command says so: "if the allowance is
       *  too low". Only text. */
      onlyIf?: string;
      reads?: { name: string; step: number; word: number }[];
      label: string;
      line?: number;
    }
  | {
      kind: "transaction";
      action: TransactionAction;
      label: string;
      line?: number;
    };

export interface SmartBatchPlan {
  version: 1;
  salt: Hex;
  chainId: number;
  account: Address;
  /** Output storage's writer differs between these authenticated routes. */
  route: "delegatecall" | "executor";
  executor: Address;
  storage: Address;
  steps: SmartBatchStep[];
  captures: { name: string; type: AbiParameter; step: number; word: number }[];
  /** Contracts used by runtime expressions, checked before submission. */
  dependencies: Address[];
  /** A step or a runtime value crosses chains (an `eez:on` call, an
   *  `@eez:on!` read): the batch's transaction is shown to its chain's
   *  gateway, and cannot be simulated before it is sent. */
  crossChain?: boolean;
}

export interface SmartCommandPlan {
  actions: Action[];
  /** Index of the call whose ABI outputs a -> [...] clause captures. */
  primaryCall?: number;
}

/** One lexical loop; each flag refers to a frozen boolean in batch storage. */
export interface SmartLoopFrame {
  parent?: SmartLoopFrame;
  active?: Live;
  iteration?: Live;
  runtimeControl?: boolean;
  /** The depth of the scope of its passes. */
  scope?: number;
}

/** The depth of the scope a live branch opened: what is assigned in the
 *  branch ends with it. Undefined outside one. */
export function smartBranchScope(state: SmartBatchState): number | undefined {
  let scope = state.condition ? state.branch : undefined;
  for (let loop = state.loop; loop; loop = loop.parent)
    if (loop.active || loop.iteration)
      scope = Math.max(scope ?? 0, loop.scope ?? 0);
  return scope;
}

/** Assigns what a line gives to names of the script. A known variable belongs
 *  to the script and a live one to its smart block, wherever they are
 *  assigned. What a definition of a module sets ends with its call, and what a
 *  live branch sets, with the branch. */
export function assignInScope(
  bindings: BindingsManager,
  state: SmartBatchState | undefined,
  assignments: [string, Value | null][],
  live: boolean,
): void {
  const branch = state && smartBranchScope(state);
  for (const [name] of assignments) {
    const held = bindings.depthOf(name, BindingsSpace.USER);
    if (branch !== undefined && held !== undefined && held < branch)
      throw new ErrorException(
        `${name} is assigned outside this block, which may not run: that is decided on-chain. Use another name, or choose the value with @ifElse!`,
      );
  }
  const scope = Math.max(
    bindings.callDepth ?? 0,
    live ? (state?.scope ?? bindings.depth) : 0,
    branch ?? 0,
  );
  bindings.assignManyAt(
    Math.min(scope, bindings.depth),
    assignments,
    BindingsSpace.USER,
  );
}

/** Whether a line of a definition may be skipped by a condition of the
 *  definition itself, and not only by one around its call. */
export function isLiveInDefinition(state: SmartBatchState): boolean {
  if (state.condition !== state.entry) return true;
  for (let loop = state.loop; loop; loop = loop.parent)
    if (loop.active || loop.iteration) return true;
  return false;
}

export function hasSmartCondition(state: SmartBatchState): boolean {
  if (state.condition) return true;
  for (let loop = state.loop; loop; loop = loop.parent)
    if (loop.active || loop.iteration) return true;
  return false;
}

/** Interpretation-only state; the finished plan contains no closures or AST. */
export interface SmartBatchState {
  plan: SmartBatchPlan;
  condition?: Live;
  /** The condition around the call of the definition being run. */
  entry?: Live;
  /** The depth of the scope that depends on `condition`. */
  branch?: number;
  /** The depth of the scope of the smart block. */
  scope?: number;
  loop?: SmartLoopFrame;
  snapshots: WeakMap<Live, Live>;
  /** Forget reads whose storage writes are about to be removed from the plan. */
  rollbackSnapshots(firstStep: number): void;
  append(
    module: Module,
    node: CommandExpressionNode,
    result: SmartCommandPlan,
  ): Promise<void>;
  /** Keeps what the call of a step already in the plan returns. */
  capture(module: Module, slots: DestructureSlot[], step: number): void;
  snapshot(
    ctx: CompileCtx,
    value: Live,
    options?: { control?: boolean },
  ): Promise<Live>;
}

export interface SmartBatchAction {
  type: "smartBatch";
  chainId: number;
  from: Address;
  plan: SmartBatchPlan;
}
