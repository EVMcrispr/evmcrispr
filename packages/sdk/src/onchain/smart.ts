import type { AbiParameter, Address, Hex } from "viem";
import {
  bytesToHex,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  isAddressEqual,
  keccak256,
  parseAbi,
  toFunctionSelector,
} from "viem";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import type {
  Action,
  BlockExpressionNode,
  DestructureSlot,
  NamedArgNode,
  Node,
  NodesInterpreters,
  TransactionAction,
} from "../types";
import { BindingsSpace, isTransactionAction, NodeType } from "../types";
import { arrayDimension, arrayValues, tupleValues } from "../utils/abiShape";
import { assertCallOptions } from "../utils/block";
import { abiInteger, coerceAbiValue, getEncodedCall } from "../utils/encoders";
import { evaluateAll } from "../utils/evaluateAll";
import { Num } from "../utils/Num";
import { withSender } from "../utils/sender";
import { isTagged, named, text } from "../utils/value";
import { guardAbiInteger } from "./abi-guards";
import {
  COLLECTIONS_ADDRESS,
  CORE_ADDRESS,
  EXPRESSIONS_ADDRESS,
  OPERATIONS_ADDRESS,
} from "./addresses";
import { typedArrayFromOperand } from "./arrays";
import { defaultCompileCtx } from "./assertion";
import { concatenateResolved, encodeArgumentsParam } from "./collections";
import {
  compileCallValue,
  compileOperand,
  formatParamType,
  returnWordParam,
} from "./compile";
import { headWords, isDynamicParam } from "./construct";
import { encodeCond, encodeResolve } from "./core";
import { isBangHelperNode } from "./dispatch";
import {
  type ComposableExecution,
  constraint,
  encodeComposable,
  type InputParam,
  PARAM_TYPE,
  rawParam,
  staticCallParam,
  targetParam,
  toWord,
} from "./erc8211";
import { kindOf } from "./live";
import {
  hasRuntimeValue,
  isRuntimeValue,
  type Live,
  type SmartBatchPlan,
  type SmartBatchState,
  type SmartBatchStep,
  type SmartBatchValue,
} from "./smart-types";
import type { CompileCtx } from "./types";
import { wordRange } from "./unchecked-words";
import { constrainWord } from "./word-constraints";

/** Biconomy ERC-8211 executor, revision 6233263800be445c99269f014a54cf99690ec333. */
export const COMPOSABLE_EXECUTOR_ADDRESS: Address =
  "0x0000821108B5C9F3fe17E40811bE5b66DaF8f0e7";
export const COMPOSABLE_STORAGE_ADDRESS: Address =
  "0x00008211dea1Aca67ac55fc44AE3bF88CF41281d";
export const COMPOSABLE_STORAGE_ABI = parseAbi([
  "function readStorage(bytes32 namespace, bytes32 slot) view returns (bytes32)",
]);

import { checkBatch, runtimeValue, scopeLive } from "./live";
import type { PlanRead } from "./smart-types";

export { checkBatch, runtimeValue } from "./live";

function planRead(value: Live): PlanRead {
  const { kind, batchId, abiType, output, ...source } = value;
  if (batchId === null)
    throw new ErrorException("runtime values require a smart batch");
  return structuredClone({
    kind,
    batchId,
    abiType,
    operand: { kind: "call", ...source, cat: kindOf(value), abiType },
    ...(output ? { output } : {}),
  });
}

export function runtimeBinding(ctx: CompileCtx, node: Node): Live | undefined {
  if (node.type !== NodeType.VariableIdentifier) return;
  const value = ctx.module.bindingsManager.getBindingValue(
    String(node.value),
    BindingsSpace.USER,
  );
  if (!isRuntimeValue(value)) return;
  if (value.batchId !== ctx.interpreters.batchContext?.smartState?.plan.salt)
    throw new ErrorException(
      "runtime return values are only available inside their smart batch",
    );
  return value;
}

/** Recognize only explicit on-chain syntax and previously captured outputs. */
export async function interpretSmartValue(
  ctx: CompileCtx,
  node: Node,
  abiInput = false,
): Promise<any> {
  if (node.type === NodeType.DestructurePattern) {
    const resolve = async (slot: DestructureSlot): Promise<any> =>
      Array.isArray(slot)
        ? Promise.all(slot.map(resolve))
        : slot === null
          ? undefined
          : interpretSmartValue(ctx, {
              type: NodeType.VariableIdentifier,
              value: slot,
            });
    return Promise.all(
      (node as import("../types").DestructurePatternNode).slots.map(resolve),
    );
  }
  const binding = runtimeBinding(ctx, node);
  if (binding) return binding;
  if (node.type === NodeType.VariableIdentifier) {
    const composite = ctx.module.bindingsManager.getBindingValue(
      String(node.value),
      BindingsSpace.USER,
    );
    if (hasRuntimeValue(composite)) {
      const validate = (value: any): void => {
        if (isRuntimeValue(value)) {
          checkBatch(
            value,
            ctx.interpreters.batchContext?.smartState?.plan.salt,
          );
        } else if (value && typeof value === "object")
          Object.values(value).forEach(validate);
      };
      validate(composite);
      return composite;
    }
  }
  if (node.type === NodeType.ArrayExpression) {
    const elements = (node as any).elements as Node[];
    if (elements?.some((n) => n.type === NodeType.NamedArg)) {
      if (!elements.every((n) => n.type === NodeType.NamedArg))
        throw new ErrorException(
          "arrays cannot mix record entries (name:value) with positional elements",
        );
      const entries = elements as NamedArgNode[];
      const items = await evaluateAll(ctx.interpreters, entries, (n) =>
        interpretSmartValue(ctx, n.value, abiInput),
      );
      // Only a call signature can make a record literal a named tuple.
      // Ordinary records retain pair order, including repeated keys.
      return abiInput
        ? named(
            items,
            entries.map((n) => n.name),
          )
        : entries.map((n, i) => [text(n.name), items[i]]);
    }
    return evaluateAll(
      ctx.interpreters,
      (elements ?? node.value ?? []) as Node[],
      (n) => interpretSmartValue(ctx, n, abiInput),
    );
  }
  if (isBangHelperNode(node)) {
    const operand = await compileOperand(ctx, node);
    if (!isRuntimeValue(operand)) return operand;
    const salt = ctx.interpreters.batchContext?.smartState?.plan.salt;
    if (!salt) throw new ErrorException("runtime values require a smart batch");
    if (operand.collection) {
      const array = typedArrayFromOperand(ctx, operand, node.name);
      return runtimeValue(
        array.param,
        { ...array.element, type: `${array.element.type}[]` } as AbiParameter,
        salt,
      );
    }
    return scopeLive(operand, salt);
  }
  // ::! is explicit. Plain :: retains its normal build-time read gate.
  if (node.type === NodeType.CallExpression && (node as any).bang) {
    const { param, terminal } = await compileCallValue(ctx, node as any);
    return runtimeValue(
      param,
      terminal,
      ctx.interpreters.batchContext!.smartState!.plan.salt,
    );
  }
  const value = await ctx.interpreters.interpretNode(node);
  if (hasRuntimeValue(value))
    throw new ErrorException(
      "use an on-chain helper (!) to consume a runtime return value",
    );
  return value;
}

/** Canonical ABI encoding for constants, runtime values and composite literals. */
export function smartValueParam(
  ctx: CompileCtx,
  type: AbiParameter,
  value: any,
): InputParam {
  if (isRuntimeValue(value)) {
    const state = ctx.interpreters.batchContext?.smartState;
    checkBatch(value, state?.plan.salt);
    const snapshot = state?.snapshots.get(value);
    if (snapshot) return smartValueParam(ctx, type, snapshot);
    if (
      /^(u?int)(\d*)$/.test(type.type) &&
      /^(u?int)(\d*)$/.test(value.abiType.type)
    ) {
      if (value.scale)
        throw new ErrorException(
          "convert scaled runtime values to raw integer units before ABI encoding",
        );
      return guardAbiInteger(ctx, value.param, kindOf(value), type.type);
    }
    if (formatParamType(type) !== formatParamType(value.abiType))
      throw new ErrorException(
        `runtime value is ${formatParamType(value.abiType)}, expected ${formatParamType(type)}`,
      );
    if (type.type === "address" || type.type === "bool") {
      const max = type.type === "bool" ? 1n : (1n << 160n) - 1n;
      return staticCallParam(
        ctx.core,
        encodeResolve(constrainWord(ctx, value.param, constraint("Lte", max))),
      );
    }
    return value.param;
  }
  if (!hasRuntimeValue(value))
    return rawParam(encodeAbiParameters([type], [coerceAbiValue(type, value)]));
  const array = arrayValues(type, value);
  if (array) {
    const { items, element, length } = array;
    const members = items.map((v) => smartValueParam(ctx, element, v));
    const body = encodeArgumentsParam(
      ctx,
      `(${members.map(() => formatParamType(element)).join(",")})`,
      members,
    );
    if (length && !isDynamicParam(element)) return body;
    const head = length
      ? toWord(32n)
      : (`${toWord(32n)}${toWord(BigInt(items.length)).slice(2)}` as const);
    return concatParams(ctx, [rawParam(head), body]);
  }
  if (type.type === "tuple" && "components" in type) {
    const fields = type.components;
    const values = tupleValues(fields, value);
    const body = encodeArgumentsParam(
      ctx,
      `(${fields.map(formatParamType).join(",")})`,
      fields.map((f, i) => smartValueParam(ctx, f, values[i])),
    );
    return isDynamicParam(type)
      ? concatParams(ctx, [rawParam(toWord(32n)), body])
      : body;
  }
  throw new ErrorException(`cannot construct runtime ${type.type}`);
}

function concatParams(ctx: CompileCtx, params: InputParam[]): InputParam {
  return concatenateResolved(ctx, params);
}

function storageNamespace(plan: SmartBatchPlan): Hex {
  return keccak256(
    encodePacked(
      ["address", "address"],
      [
        plan.account,
        plan.route === "delegatecall" ? plan.account : plan.executor,
      ],
    ),
  );
}

function capturedValue(
  ctx: CompileCtx,
  plan: SmartBatchPlan,
  slot: Hex,
  type: AbiParameter,
  offset: number,
  producer: number,
): Live {
  const words = Array.from({ length: headWords(type) }, (_, i) =>
    staticCallParam(
      plan.storage,
      encodeFunctionData({
        abi: COMPOSABLE_STORAGE_ABI,
        functionName: "readStorage",
        args: [
          storageNamespace(plan),
          keccak256(
            encodePacked(["bytes32", "uint256"], [slot, BigInt(offset + i)]),
          ),
        ],
      }),
    ),
  );
  // Storage preserves raw return words. Apply the same range and padding
  // checks as a direct read before any consumer can slice the value.
  const raw = words.length === 1 ? words[0] : concatParams(ctx, words);
  const param = wordRange(type.type) ? returnWordParam(ctx, raw, [type]) : raw;
  return Object.assign(runtimeValue(param, type, plan.salt), {
    output: { step: producer, word: offset },
  });
}

function rejectEnvelope(action: TransactionAction, plan: SmartBatchPlan): void {
  if (action.from && !isAddressEqual(action.from, plan.account))
    throw new ErrorException(
      "action sender does not match the smart-batch account",
    );
  if (action.chainId !== undefined && action.chainId !== plan.chainId)
    throw new ErrorException("smart batches cannot span chains");
  assertCallOptions(action, "smart batch");
}

/** `value` where `condition` holds, and false where it does not, unread. */
export const smartAnd = (ctx: CompileCtx, condition: Live, value: Live): Live =>
  runtimeValue(
    staticCallParam(
      ctx.core,
      encodeCond(condition.param, value.param, rawParam(toWord(0n))),
    ),
    { type: "bool" },
    value.batchId,
  );

/** Combine lexical branches with all enclosing loop continuation flags. */
export function smartCondition(ctx: CompileCtx): Live | undefined {
  const state = ctx.interpreters.batchContext?.smartState;
  if (!state) return;
  let condition = state.condition;
  for (let loop = state.loop; loop; loop = loop.parent) {
    for (const flag of [loop.active, loop.iteration]) {
      if (!flag) continue;
      condition = condition ? smartAnd(ctx, flag, condition) : flag;
    }
  }
  return condition;
}

/** Which action of a command each step makes, for the box of the batch. Apart
 *  from the plan, which is only data. */
const actionOf = new WeakMap<SmartBatchStep, Action>();
/** The steps that a condition of the script may skip. */
const inBranch = new WeakSet<SmartBatchStep>();

/** The actions a plan makes, in order, and whether each waits for a condition
 *  that is decided on chain. */
export const plannedActions = (
  plan: SmartBatchPlan,
): { action: Action; conditional: boolean }[] =>
  plan.steps.flatMap((step) => {
    const action = actionOf.get(step);
    return action
      ? [
          {
            action,
            conditional: inBranch.has(step),
          },
        ]
      : [];
  });

const IN_A_CONDITION =
  "return capture inside a runtime conditional requires an executor with conditional output storage";

export function createSmartBatchState(
  plan: SmartBatchPlan,
  interpreters: NodesInterpreters,
): SmartBatchState {
  /** Keeps what the call of a step returns, and names it for the rest of the
   *  block. */
  const captureOutputs = (
    module: Module,
    ctx: CompileCtx,
    capture: DestructureSlot[],
    execution: ComposableExecution,
    outputs: readonly AbiParameter[],
    step: number,
  ) => {
    if (!outputs.length)
      throw new ErrorException(
        "return capture requires ABI outputs; add returns (...) to the exec signature",
      );
    if (outputs.some(isDynamicParam))
      throw new ErrorException(
        "smart return capture supports static ABI results only",
      );
    const slot = keccak256(
      encodePacked(["bytes32", "uint256"], [plan.salt, BigInt(step)]),
    );
    const count = outputs.reduce((sum, output) => sum + headWords(output), 0);
    const output = {
      fetcherType: 0,
      paramData: encodeAbiParameters(
        [{ type: "uint256" }, { type: "address" }, { type: "bytes32" }],
        [BigInt(count), plan.storage, slot],
      ),
    } as const;
    const assignments: [string, Live][] = [];
    const captures: SmartBatchPlan["captures"] = [];
    const bind = (
      slots: DestructureSlot[],
      types: readonly AbiParameter[],
      start: number,
    ) => {
      if (slots.length > types.length)
        throw new ErrorException(
          "return capture has more slots than ABI outputs",
        );
      let offset = start;
      for (let n = 0; n < types.length; n++) {
        const type = types[n];
        const name = slots[n];
        if (Array.isArray(name)) {
          const array = arrayDimension(type);
          const fields =
            type.type === "tuple" && "components" in type
              ? type.components
              : array?.length
                ? Array.from(
                    { length: Number(array.length) },
                    () => array.element,
                  )
                : undefined;
          if (!fields)
            throw new ErrorException(
              "nested return destructuring requires a static tuple or array",
            );
          bind(name, fields, offset);
        } else if (name) {
          assignments.push([
            `$${name}`,
            capturedValue(ctx, plan, slot, type, offset, step),
          ]);
          captures.push({
            name,
            type,
            step: step,
            word: offset,
          });
        }
        offset += headWords(type);
      }
    };
    bind(capture, outputs, 0);
    const bindings = module.bindingsManager;
    bindings.assignManyAt(
      Math.max(bindings.callDepth ?? 0, state.scope ?? 0),
      assignments,
      BindingsSpace.USER,
    );
    execution.outputParams.push(output);
    for (const capture of captures) plan.captures.push(capture);
  };
  const snapshotInputs = new WeakMap<SmartBatchStep, Live>();
  const state: SmartBatchState = {
    plan,
    snapshots: new WeakMap(),
    rollbackSnapshots(firstStep) {
      for (let i = firstStep; i < plan.steps.length; i++) {
        const input = snapshotInputs.get(plan.steps[i]);
        if (input) state.snapshots.delete(input);
      }
    },
    async append(module, node, result) {
      const { actions } = result;
      let { primaryCall } = result;
      if (primaryCall !== undefined && primaryCall < 0)
        primaryCall += actions.length;
      if (node.returnCapture && primaryCall === undefined) {
        if (result.actions.length !== 1)
          throw new ErrorException(
            "return capture requires a declared primary call",
          );
        primaryCall = 0;
      }
      if (
        node.returnCapture &&
        (primaryCall === undefined ||
          !Number.isSafeInteger(primaryCall) ||
          primaryCall < 0 ||
          primaryCall >= actions.length)
      )
        throw new ErrorException(
          "return capture has no primary transaction call",
        );
      const ctx = defaultCompileCtx(module, {
        ...interpreters,
        batchContext: {
          name: "smart batch",
          hasActions: true,
          smart: true,
          smartState: state,
        },
      });
      const branch = smartCondition(ctx);
      if (branch && node.returnCapture)
        throw new ErrorException(IN_A_CONDITION);
      // Check the whole command before publishing any steps or captures.
      if (!actions.every(isTransactionAction))
        throw new ErrorException(
          "smart batches accept transaction actions only",
        );
      for (const action of actions) rejectEnvelope(action, plan);
      const steps: SmartBatchStep[] = [];
      let publishCapture: (() => void) | undefined;
      for (const [i, action] of actions.entries()) {
        const call = getEncodedCall(action);
        const capture = i === primaryCall ? node.returnCapture : undefined;
        const own = action.onlyIf;
        if (own && capture) throw new ErrorException(IN_A_CONDITION);
        const condition =
          own && branch
            ? smartAnd(ctx, branch, own.holds)
            : (own?.holds ?? branch);
        const label = `${branch ? "conditional " : ""}${node.module ? `${node.module}:` : ""}${node.name}`;
        let execution: ComposableExecution;
        if (call && (action.plannedCall || capture)) {
          if (action.receiptCheck)
            throw new ErrorException(
              "runtime calls requiring an inner receipt outcome cannot be smart-batched",
            );
          if (!isRuntimeValue(call.target) && BigInt(call.target) === 0n)
            throw new ErrorException(
              "ERC-8211 cannot execute a typed call to the zero address",
            );
          if (action.operation === 1)
            throw new ErrorException(
              "dynamic delegatecalls and delegatecall return captures are unsupported",
            );
          if (call.args.length !== call.abi.inputs.length)
            throw new ErrorException(
              `${call.abi.name} expects ${call.abi.inputs.length} arguments`,
            );
          const args = call.args.map((v, n) =>
            smartValueParam(ctx, call.abi.inputs[n], v),
          );
          let target = smartValueParam(ctx, { type: "address" }, call.target);
          if (isRuntimeValue(call.target))
            target = staticCallParam(
              ctx.core,
              encodeResolve(constrainWord(ctx, target, constraint("Gte", 1n))),
            );
          const inputParams = [
            { ...target, paramType: PARAM_TYPE.Target },
            {
              ...smartValueParam(
                ctx,
                { type: "uint256" },
                call.value ?? action.value ?? 0n,
              ),
              paramType: PARAM_TYPE.Value,
            },
            ...(call.rawData
              ? [call.rawInput ?? rawParam(`0x${call.rawData.slice(10)}`)]
              : !hasRuntimeValue(call.args)
                ? [
                    rawParam(
                      encodeAbiParameters(
                        call.abi.inputs,
                        call.args.map((value, n) =>
                          coerceAbiValue(call.abi.inputs[n], value),
                        ),
                      ),
                    ),
                  ]
                : call.abi.inputs.every((input) => !isDynamicParam(input))
                  ? args
                  : [
                      encodeArgumentsParam(
                        ctx,
                        `(${call.abi.inputs.map(formatParamType).join(",")})`,
                        args,
                      ),
                    ]),
          ];
          execution = {
            functionSig: call.rawData
              ? (call.rawData.slice(0, 10) as Hex)
              : toFunctionSelector(call.abi),
            inputParams,
            outputParams: [],
          };
        } else {
          if (!action.to)
            throw new ErrorException(
              "plain CREATE deployments cannot be smart-batched",
            );
          const data = action.data ?? "0x";
          if (
            data.length < 10 ||
            BigInt(action.to) === 0n ||
            action.operation === 1 ||
            action.receiptCheck
          ) {
            if (condition)
              throw new ErrorException(
                "runtime conditionals require composable calls; short calldata and delegatecalls cannot be conditionally executed by this executor",
              );
            if (capture)
              throw new ErrorException(
                "return capture requires a typed CALL with declared ABI outputs",
              );
            const step: SmartBatchStep = {
              kind: "transaction",
              action,
              label,
              line: node.loc?.start.line,
            };
            actionOf.set(step, action);
            steps.push(step);
            continue;
          }
          execution = {
            functionSig: data.slice(0, 10) as Hex,
            inputParams: [
              targetParam(action.to),
              {
                ...rawParam(toWord(action.value ?? 0n)),
                paramType: PARAM_TYPE.Value,
              },
              rawParam(`0x${data.slice(10)}`),
            ],
            outputParams: [],
          };
        }
        if (capture)
          publishCapture = () =>
            captureOutputs(
              module,
              ctx,
              capture,
              execution,
              call?.abi.outputs ?? [],
              plan.steps.length + i,
            );
        if (condition) {
          execution.inputParams = execution.inputParams.map((param) => ({
            ...staticCallParam(
              ctx.core,
              encodeCond(
                condition!.param,
                param,
                rawParam(
                  param.paramType === PARAM_TYPE.CallData ? "0x" : toWord(0n),
                ),
              ),
            ),
            paramType: param.paramType,
          }));
        }
        const dynamicFields: string[] = condition ? ["condition"] : [];
        const serializableValue = (
          value: any,
          field: string,
          type?: AbiParameter,
        ): SmartBatchValue => {
          if (isRuntimeValue(value)) {
            dynamicFields.push(field);
            checkBatch(value, plan.salt);
            // A prior approval snapshot is the value the call actually consumes.
            return planRead(state.snapshots.get(value) ?? value);
          }
          if (type && !arrayDimension(type) && type.type !== "tuple") {
            const fixed = coerceAbiValue(type, value);
            return (
              type.type === "string" ? String(fixed) : fixed
            ) as SmartBatchValue;
          }
          if (value instanceof Num) return abiInteger(value);
          if (isTagged(value)) return value.value;
          if (typeof value === "number") return BigInt(value);
          if (type?.type === "tuple" && "components" in type)
            return tupleValues(type.components, value).map((v, n) =>
              serializableValue(v, `${field}[${n}]`, type.components[n]),
            );
          if (Array.isArray(value)) {
            const element = type && arrayDimension(type)?.element;
            return value.map((v, n) =>
              serializableValue(v, `${field}[${n}]`, element),
            );
          }
          if (value && typeof value === "object")
            return Object.fromEntries(
              Object.entries(value).map(([name, v]) => [
                name,
                serializableValue(v, `${field}.${name}`),
              ]),
            );
          return value;
        };
        if (call?.rawInput) dynamicFields.push("data");
        const typedCall = call
          ? {
              target: serializableValue(call.target, "target") as
                | Address
                | PlanRead,
              abi: call.abi,
              args: call.args.map((value, n) =>
                serializableValue(
                  value,
                  call.abi.inputs[n]?.name || `arg${n + 1}`,
                  call.abi.inputs[n],
                ),
              ),
              value: serializableValue(
                call.value ?? action.value ?? 0n,
                "value",
              ) as bigint | PlanRead,
              ...(call.rawData ? { rawData: call.rawData } : {}),
              ...(call.rawInput ? { rawInput: call.rawInput } : {}),
            }
          : undefined;
        const wire = JSON.stringify(execution).toLowerCase();
        const reads = plan.captures
          .filter((capture) => {
            if (capture.step >= plan.steps.length) return false;
            const slot = keccak256(
              encodePacked(
                ["bytes32", "uint256"],
                [plan.salt, BigInt(capture.step)],
              ),
            );
            return Array.from({ length: headWords(capture.type) }, (_, n) =>
              keccak256(
                encodePacked(
                  ["bytes32", "uint256"],
                  [slot, BigInt(capture.word + n)],
                ),
              ),
            ).some((key) => wire.includes(key.slice(2).toLowerCase()));
          })
          .map(({ name, step, word }) => ({ name, step, word }));
        const step: SmartBatchStep = {
          kind: "composable",
          execution,
          ...(typedCall ? { call: typedCall } : {}),
          dynamicFields,
          ...(condition ? { condition: planRead(condition) } : {}),
          ...(own
            ? {
                onlyIf: branch
                  ? `if its condition holds and ${own.says.replace(/^if /, "")}`
                  : own.says,
              }
            : {}),
          reads,
          label,
          line: node.loc?.start.line,
        };
        actionOf.set(step, action);
        if (branch) inBranch.add(step);
        steps.push(step);
      }
      // Only the primary call can bind outputs. Validate every action
      // before replacing a binding or changing the route of the batch.
      publishCapture?.();
      if (actions.some((action) => action.crossChain)) plan.crossChain = true;
      for (const step of steps) plan.steps.push(step);
    },
    capture(module, slots, at) {
      const step = plan.steps[at];
      if (step?.kind !== "composable" || !step.call)
        throw new ErrorException(
          "return capture requires a typed CALL with declared ABI outputs",
        );
      if (step.condition) throw new ErrorException(IN_A_CONDITION);
      captureOutputs(
        module,
        defaultCompileCtx(module, interpreters),
        slots,
        step.execution,
        step.call.abi.outputs,
        at,
      );
    },
    async snapshot(ctx, value, options) {
      checkBatch(value, plan.salt);
      checkBatch(value, ctx.interpreters.batchContext?.smartState?.plan.salt);
      const condition = options?.control ? undefined : smartCondition(ctx);
      const previous = state.snapshots.get(value);
      if (previous) return previous;
      if (isDynamicParam(value.abiType))
        throw new ErrorException(
          "cross-call snapshots require static ABI values",
        );
      const slot = keccak256(
        encodePacked(
          ["bytes32", "uint256"],
          [plan.salt, BigInt(plan.steps.length)],
        ),
      );
      // A no-target executor entry can capture a STATIC_CALL without making a write call.
      const resolveAbi = parseAbi([
        "struct Constraint { uint8 constraintType; bytes referenceData; }",
        "struct InputParam { uint8 paramType; uint8 fetcherType; bytes paramData; Constraint[] constraints; }",
        "function resolve(InputParam param) view",
      ]);
      const data = encodeFunctionData({
        abi: resolveAbi,
        functionName: "resolve",
        args: [
          condition
            ? staticCallParam(
                ctx.core,
                encodeCond(
                  condition.param,
                  value.param,
                  rawParam(`0x${"00".repeat(32 * headWords(value.abiType))}`),
                ),
              )
            : value.param,
        ],
      });
      plan.steps.push({
        kind: "composable",
        label: condition ? "conditional snapshot" : "snapshot runtime value",
        ...(condition ? { condition: planRead(condition) } : {}),
        execution: {
          functionSig: "0x00000000",
          inputParams: [],
          outputParams: [
            {
              fetcherType: 1,
              paramData: encodeAbiParameters(
                [
                  { type: "uint256" },
                  { type: "address" },
                  { type: "bytes" },
                  { type: "address" },
                  { type: "bytes32" },
                ],
                [
                  BigInt(headWords(value.abiType)),
                  ctx.core,
                  data,
                  plan.storage,
                  slot,
                ],
              ),
            },
          ],
        },
      });
      const captured = capturedValue(
        ctx,
        plan,
        slot,
        value.abiType,
        0,
        plan.steps.length - 1,
      );
      if (value.scale !== undefined) captured.scale = value.scale;
      // A skipped branch stores a zero fallback, which must never replace an
      // expression used later outside that branch.
      if (!condition) {
        snapshotInputs.set(plan.steps[plan.steps.length - 1], value);
        state.snapshots.set(value, captured);
      }
      return captured;
    },
  };
  return state;
}

export async function compileSmartBatch(
  module: Module,
  block: BlockExpressionNode,
  interpreters: NodesInterpreters,
  options: {
    name: string;
    account: Address;
    route: SmartBatchPlan["route"];
    salt?: Hex;
    blockInitializer?: () => Promise<void>;
  },
): Promise<SmartBatchPlan> {
  const salt =
    options.salt ?? bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  if (!/^0x[\da-fA-F]{64}$/.test(salt))
    throw new ErrorException("--salt must be bytes32");
  const plan: SmartBatchPlan = {
    version: 1,
    salt,
    chainId: await module.getChainId(),
    account: options.account,
    route: options.route,
    executor: COMPOSABLE_EXECUTOR_ADDRESS,
    storage: COMPOSABLE_STORAGE_ADDRESS,
    steps: [],
    captures: [],
    dependencies: [],
  };
  const state = createSmartBatchState(plan, interpreters);
  module.bindingsManager.enterScope();
  state.scope = module.bindingsManager.depth;
  try {
    await withSender(module, options.account, async () => {
      await interpreters.interpretNode(block, {
        batchContext: {
          name: options.name,
          smart: true,
          smartState: state,
          hasActions: false,
        },
        blockInitializer: options.blockInitializer,
      });
    });
  } finally {
    module.bindingsManager.exitScope();
  }
  const serialized = JSON.stringify(plan, (_key, value) =>
    typeof value === "bigint" ? value.toString() : value,
  ).toLowerCase();
  plan.dependencies = [
    CORE_ADDRESS,
    OPERATIONS_ADDRESS,
    COLLECTIONS_ADDRESS,
    EXPRESSIONS_ADDRESS,
  ].filter((address) => serialized.includes(address.slice(2).toLowerCase()));
  return plan;
}

/** Keep short calldata and explicit static delegatecalls outside ERC-8211. */
export function lowerSmartBatch(plan: SmartBatchPlan): TransactionAction[] {
  const actions: TransactionAction[] = [];
  let executions: ComposableExecution[] = [];
  const flush = () => {
    if (!executions.length) return;
    actions.push({
      to: plan.executor,
      value: 0n,
      data: encodeComposable(executions, plan.route),
      operation: plan.route === "delegatecall" ? 1 : 0,
    });
    executions = [];
  };
  for (const step of plan.steps) {
    if (step.kind === "composable") executions.push(step.execution);
    else {
      flush();
      actions.push(step.action);
    }
  }
  flush();
  return actions;
}

const activeContexts = new WeakMap<Module, CompileCtx>();

/** Run a part of a smart-batch line that is built ahead and not compiled:
 *  a command that collects an ordinary block of its own (the transaction a
 *  Safe executes) inside a smart batch. Its lines see no compile context,
 *  so they read the chain and encode fixed calls as they do anywhere else. */
export async function withoutSmartCompileContext<T>(
  module: Module,
  run: () => Promise<T>,
): Promise<T> {
  const suspended = activeContexts.get(module);
  if (!suspended) return run();
  activeContexts.delete(module);
  try {
    return await run();
  } finally {
    activeContexts.set(module, suspended);
  }
}
export function getSmartCompileContext(module: Module): CompileCtx | undefined {
  return activeContexts.get(module);
}
export async function withSmartCompileContext<T>(
  module: Module,
  ctx: CompileCtx,
  run: () => Promise<T>,
): Promise<T> {
  const previous = activeContexts.get(module);
  activeContexts.set(module, ctx);
  try {
    return await run();
  } finally {
    if (previous) activeContexts.set(module, previous);
    else activeContexts.delete(module);
  }
}
