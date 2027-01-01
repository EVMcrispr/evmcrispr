import type { AbiFunction, AbiParameter, Address } from "viem";
import { maxUint256, parseAbiItem } from "viem";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import { Num } from "../utils/Num";
import { isTagged, named, tupleNames } from "../utils/value";
import { canonicalArgSpec } from "./collections";
import { constOperand, formatParamType, lensSelectData } from "./compile";
import { buildCall, callParam, headWords, isDynamicParam } from "./construct";
import { encodeNav, encodePick, encodeResolve, LEN_STEP } from "./core";
import { constraint, staticCallParam, targetParam } from "./erc8211";
import { scopeLive } from "./live";
import {
  checkBatch,
  getSmartCompileContext,
  runtimeValue,
  smartValueParam,
} from "./smart";
import { isRuntimeValue, type Live } from "./smart-types";
import type { CompileCtx } from "./types";
import { constrainWord } from "./word-constraints";
export type SmartAmount = bigint | Live;

export function amountOperand(ctx: CompileCtx, value: SmartAmount) {
  if (!isRuntimeValue(value)) return constOperand(Num.fromBigInt(value));
  checkBatch(value, ctx.interpreters.batchContext?.smartState?.plan.salt);
  return value;
}

/** Select a typed runtime tuple/array element without evaluating it at build time. */
export function smartValueElement(
  module: Module,
  value: Live,
  index: number,
): Live {
  const match = value.abiType.type.match(/\[(\d*)\]$/);
  const element =
    value.abiType.type === "tuple"
      ? (
          value.abiType as AbiParameter & {
            components: readonly AbiParameter[];
          }
        ).components[index]
      : match
        ? ({
            ...value.abiType,
            type: value.abiType.type.slice(0, -match[0].length),
          } as AbiParameter)
        : undefined;
  if (
    !element ||
    (match?.[1] && index >= Number(match[1])) ||
    !Number.isInteger(index) ||
    index < 0
  )
    throw new ErrorException(
      "expected an in-bounds runtime tuple or array element",
    );
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime arrays require a smart batch");
  checkBatch(value, ctx.interpreters.batchContext?.smartState?.plan.salt);
  return runtimeValue(
    staticCallParam(
      ctx.core,
      encodeNav(value.param, `(${formatParamType(value.abiType)})`, [
        0n,
        BigInt(index),
      ]),
    ),
    element,
    value.batchId,
  );
}

export function smartArrayLength(module: Module, value: Live): SmartAmount {
  const match = value.abiType.type.match(/\[(\d*)\]$/);
  if (!match) throw new ErrorException("expected a runtime array");
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime arrays require a smart batch");
  checkBatch(value, ctx.interpreters.batchContext?.smartState?.plan.salt);
  if (match[1]) return BigInt(match[1]);
  return runtimeValue(
    staticCallParam(
      ctx.core,
      encodeNav(value.param, `(${formatParamType(value.abiType)})`, [
        0n,
        LEN_STEP,
      ]),
    ),
    { type: "uint256" },
    value.batchId,
  );
}

/** Assignments capture values now in the execution sequence, never on later use. */
export async function snapshotSmartValue(
  module: Module,
  value: any,
): Promise<any> {
  if (isRuntimeValue(value)) {
    if (value.output) {
      checkBatch(
        value,
        getSmartCompileContext(module)?.interpreters.batchContext?.smartState
          ?.plan.salt,
      );
      return value;
    }
    return snapshotSmartAmount(module, value);
  }
  if (Array.isArray(value)) {
    const result = [];
    for (const item of value)
      result.push(await snapshotSmartValue(module, item));
    const names = tupleNames(value);
    return names ? named(result, names) : result;
  }
  if (
    value &&
    typeof value === "object" &&
    !(value instanceof Num) &&
    !isTagged(value)
  ) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      result[key] = await snapshotSmartValue(module, item);
    return result;
  }
  return value;
}

/** A live value as the EVM type a definition declares. One that may not fit is
 *  checked when the batch runs, which reverts if it does not. */
export function smartValueAs(
  module: Module,
  type: AbiParameter,
  value: Live,
): Live {
  if (formatParamType(type) === formatParamType(value.abiType)) return value;
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime values require a smart batch");
  return runtimeValue(smartValueParam(ctx, type, value), type, value.batchId);
}

export function positiveRuntimeAmount(module: Module, value: Live): Live {
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime amounts require a smart batch");
  const param = smartValueParam(ctx, { type: "uint256" }, value);
  // Both executors use positional constraints; merge guards on this word.
  return runtimeValue(
    staticCallParam(
      ctx.core,
      encodeResolve(constrainWord(ctx, param, constraint("Gte", 1n))),
    ),
    { type: "uint256" },
    value.batchId,
  );
}

/** An amount argument as base units, more than zero. `module` lets it be a
 *  value a smart batch reads when it runs; `name` is what errors call it. */
export function parseAmount(
  value: unknown,
  module?: undefined,
  name?: string,
): bigint;
export function parseAmount(
  value: unknown,
  module: Module,
  name?: string,
): SmartAmount;
export function parseAmount(
  value: unknown,
  module?: Module,
  name = "<amount>",
): SmartAmount {
  return amountOf(value, module, name, "a number");
}

/** The same for an argument declared `["command", "number"]`, where the word
 *  `max` stands for everything there is. */
export function parseAmountOrMax(
  value: unknown,
  module?: Module,
  name = "<amount>",
): SmartAmount | "max" {
  return value === "max"
    ? "max"
    : amountOf(value, module, name, "a number or the keyword `max`");
}

function amountOf(
  value: unknown,
  module: Module | undefined,
  name: string,
  expected: string,
): SmartAmount {
  if (isRuntimeValue(value)) {
    if (!module)
      throw new ErrorException("runtime amount requires a compilation context");
    return positiveRuntimeAmount(module, value);
  }
  let number: Num;
  try {
    number = Num(value as string);
  } catch {
    throw new ErrorException(`${name} must be ${expected}, got ${value}`);
  }
  if ((typeof value === "string" || isTagged(value)) && !number.isInteger())
    throw new ErrorException(`${name} must be a whole number, got ${value}`);
  const amount = number.toBigInt();
  if (amount <= 0n)
    throw new ErrorException(`${name} must be greater than zero`);
  if (amount > maxUint256)
    throw new ErrorException(`${name} must fit in a uint256`);
  return amount;
}

export function smartRead(
  module: Module,
  target: Address,
  signature: string,
  args: unknown[],
  output: AbiParameter = { type: "uint256" },
): Live {
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime reads require a smart batch");
  const fn = parseAbiItem(`function ${signature}`) as AbiFunction;
  const specs = fn.inputs.map((type, i) =>
    canonicalArgSpec(ctx, type, smartValueParam(ctx, type, args[i])),
  );
  return runtimeValue(
    callParam(ctx, targetParam(target), buildCall(ctx, fn, specs)),
    output,
    ctx.interpreters.batchContext!.smartState!.plan.salt,
  );
}

/** Snapshot a derived protocol amount before approvals can affect its inputs. */
export async function snapshotSmartAmount(
  module: Module,
  value: SmartAmount,
): Promise<SmartAmount> {
  if (!isRuntimeValue(value)) return value;
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime amounts require a smart batch");
  return ctx.interpreters.batchContext!.smartState!.snapshot(ctx, value);
}

/** Preserve checked integer semantics for protocol-side scaling and limits. */
export async function smartArithmetic(
  module: Module,
  operator: "+" | "-" | "*" | "/",
  left: SmartAmount,
  right: SmartAmount,
): Promise<SmartAmount> {
  if (!isRuntimeValue(left) && !isRuntimeValue(right)) {
    if (operator === "+") return left + right;
    if (operator === "-") return left - right;
    if (operator === "*") return left * right;
    return left / right;
  }
  const ctx = getSmartCompileContext(module);
  if (!ctx)
    throw new ErrorException("runtime arithmetic requires a smart batch");
  const { compileCheckedExpr, operandNode } = await import("./compile");
  const { NodeType } = await import("../types");
  const operand = await compileCheckedExpr(ctx, [
    operandNode(amountOperand(ctx, left)),
    { type: NodeType.Bareword, value: operator === "/" ? "//" : operator },
    operandNode(amountOperand(ctx, right)),
  ]);
  if (!isRuntimeValue(operand))
    throw new ErrorException("expected a runtime arithmetic result");
  return scopeLive(
    operand,
    ctx.interpreters.batchContext!.smartState!.plan.salt,
  );
}

/** Apply a protocol range to the resolved word without evaluating a preview. */
export function boundedRuntimeAmount(
  module: Module,
  value: Live,
  min: bigint,
  max: bigint,
  abiType = "uint256",
): Live {
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime amounts require a smart batch");
  const param = smartValueParam(ctx, { type: abiType }, value);
  return runtimeValue(
    staticCallParam(
      ctx.core,
      encodeResolve(
        constrainWord(
          ctx,
          constrainWord(ctx, param, constraint("Gte", min)),
          constraint("Lte", max),
        ),
      ),
    ),
    { type: abiType },
    value.batchId,
  );
}

/** A live read selecting one declared ABI result. */
export function smartReadOutput(
  module: Module,
  target: Address,
  signature: string,
  args: unknown[],
  index: number,
): Live {
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime reads require a smart batch");
  const fn = parseAbiItem(`function ${signature}`) as AbiFunction;
  const base = smartRead(module, target, signature, args);
  const output = fn.outputs[index];
  if (!output) throw new ErrorException("missing ABI output");
  if (isDynamicParam(output) || headWords(output) !== 1)
    throw new ErrorException(
      "smartReadOutput requires a single static ABI word; use smartReadLens for compound results",
    );
  const word = fn.outputs
    .slice(0, index)
    .reduce((total, p) => total + (isDynamicParam(p) ? 1 : headWords(p)), 0);
  // Pick validates returndata length; it cannot turn short data into a stale value.
  return runtimeValue(
    staticCallParam(ctx.core, encodePick(base.param, BigInt(word))),
    output,
    base.batchId,
  );
}

export function smartOperation(
  module: Module,
  name: "min" | "max" | "bitOr",
  left: SmartAmount,
  right: SmartAmount,
): SmartAmount {
  if (!isRuntimeValue(left) && !isRuntimeValue(right))
    return name === "min"
      ? left < right
        ? left
        : right
      : name === "max"
        ? left > right
          ? left
          : right
        : left | right;
  const ctx = getSmartCompileContext(module);
  if (!ctx)
    throw new ErrorException("runtime operations require a smart batch");
  return smartRead(
    module,
    ctx.operators,
    `${name}(uint256,uint256) returns (uint256)`,
    [left, right],
  );
}

/** Select a nested ABI result using the same validated lens as inline calls. */
export function smartReadLens(
  module: Module,
  target: Address,
  signature: string,
  args: unknown[],
  slots: unknown[],
): Live {
  const ctx = getSmartCompileContext(module);
  if (!ctx) throw new ErrorException("runtime reads require a smart batch");
  const fn = parseAbiItem(`function ${signature}`) as AbiFunction;
  const base = smartRead(module, target, signature, args);
  const lens = lensSelectData(base.param, fn.outputs, slots, signature);
  return runtimeValue(
    staticCallParam(ctx.core, lens.data),
    lens.terminal,
    base.batchId,
  );
}

/** A protocol precondition evaluated in order, before any prerequisite calls. */
export async function assertSmartComparison(
  module: Module,
  left: SmartAmount,
  operator: ">" | ">=" | "<" | "<=",
  right: SmartAmount,
  message: string,
): Promise<void> {
  if (!isRuntimeValue(left) && !isRuntimeValue(right)) {
    const ok =
      operator === ">"
        ? left > right
        : operator === ">="
          ? left >= right
          : operator === "<"
            ? left < right
            : left <= right;
    if (!ok) throw new ErrorException(message);
    return;
  }
  const ctx = getSmartCompileContext(module);
  if (!ctx)
    throw new ErrorException("runtime assertions require a smart batch");
  const { compileAssertion, assertionAction } = await import("./assertion");
  const { operandNode } = await import("./compile");
  const { NodeType } = await import("../types");
  const node = (value: SmartAmount) => operandNode(amountOperand(ctx, value));
  const compiled = await compileAssertion(ctx, {
    call: node(left),
    operator,
    expected: node(right),
    message,
  });
  await ctx.interpreters.batchContext!.smartState!.append(
    module,
    {
      type: NodeType.CommandExpression,
      name: "protocol-bound",
      args: [],
      opts: [],
    },
    { actions: [assertionAction(compiled)] },
  );
}
