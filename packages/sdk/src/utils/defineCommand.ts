import { ErrorException, ExperimentalDisabledError } from "../errors";
import type { Module } from "../Module";
import type { Live } from "../onchain/smart-types";
import type {
  Action,
  BatchableSpec,
  BlockExpressionNode,
  CommandExpressionNode,
  CommandReport,
  CompletionOverrides,
  DeclaredErrors,
  FailFn,
  HelperFunctionNode,
  ICommand,
  NoDeclaredErrors,
  NodesInterpreters,
  NormalizedDeclaredErrorsOf,
  ReturnedTask,
  Task,
} from "../types";
import { NodeType, returned } from "../types";
import type { OutputDef } from "../types/outputs";
import {
  isSpecialArgType as isSpecialType,
  nodeMatchesSpecialType,
} from "./argAlignment";
import { buildArgsLengthErrorMsg, checkOpts, getOptValue } from "./args";
import {
  commandBlockArguments,
  computeCommandArity,
  prepareCommandArity,
  typeIncludes,
  unsupportedSmartBlockMessage,
} from "./arity";
import {
  type Arguments,
  argument,
  type Options,
  prepareFields,
  validateFields,
} from "./authoring";
import { createFail, normalizeDeclaredErrors } from "./declaredErrors";
import { evaluateAll } from "./evaluateAll";
import {
  experimentalDisabledMessage,
  isExperimentalEnabled,
} from "./experimental";
import type { OutputWasFirst } from "./formerOutput";
import type { PassedOn } from "./passOn";
import {
  type ArgDef,
  coerceArgType,
  findAbiArgForRest,
  type OptDef,
  validateArgType,
  wholeArg,
  wrongKeyword,
} from "./schema";
import { silentReport } from "./silentReport";
import { asTask, TaskReference, taskValues } from "./taskReference";
import { type Data, text, type Value } from "./value";

type ExtractResult = { ok: true; value: any } | { ok: false };

function extractSpecialArg(
  def: ArgDef,
  astNode: any,
  blockNode: BlockExpressionNode | undefined,
): ExtractResult {
  const types = Array.isArray(def.type) ? def.type : [def.type];

  if (types.includes("block") && blockNode) {
    return { ok: true, value: blockNode };
  }
  if (types.includes("expression") && astNode) {
    return { ok: true, value: astNode };
  }
  if (
    types.includes("keyword") &&
    astNode &&
    !(def.optional && !nodeMatchesSpecialType(def.type, astNode, def.name))
  ) {
    if (astNode.type !== NodeType.Bareword || astNode.value !== def.name)
      throw new ErrorException(wrongKeyword(def.name, astNode));
    return { ok: true, value: astNode.value };
  }
  if (types.includes("command") && astNode?.type === NodeType.Bareword) {
    return { ok: true, value: astNode.value };
  }
  if (
    types.includes("helper") &&
    astNode?.type === NodeType.HelperFunctionExpression
  ) {
    return { ok: true, value: (astNode as HelperFunctionNode).name };
  }
  if (types.includes("variable")) {
    if (astNode?.type === NodeType.VariableIdentifier) {
      if (!def.allowConfig && String(astNode.value).includes(":")) {
        throw new ErrorException(
          `${astNode.value}: config variables can only be assigned with set`,
        );
      }
      return { ok: true, value: astNode.value };
    }
    if (def.pattern && astNode?.type === NodeType.DestructurePattern) {
      return { ok: true, value: astNode.slots };
    }
  }

  return { ok: false };
}

export interface CommandContext<
  E extends DeclaredErrors = DeclaredErrors,
  O extends OptDef[] = OptDef[],
> {
  opts: Options<O>;
  /** Refuse to run with one of the command's declared errors, typed
   *  against their names and exact field shapes. Always throws. */
  fail: FailFn<E>;
  node: CommandExpressionNode;
  interpreters: NodesInterpreters;
  /** Says what the command does. */
  report: CommandReport;
  /** Leaves one of the command's `outputs`, for `> $name`. */
  /** A value a smart batch computes on-chain is named `$name!`, and is what
   *  it was before the command's calls. */
  output(name: string, value: Data | Live | TaskReference): void;
  /** Whether the script waits for its task here (see `waits` of the
   *  command): give it to `holds` of `task.wait`. */
  waits: boolean;
}

export interface CommandConfig<
  M extends Module,
  E extends DeclaredErrors = NoDeclaredErrors,
  A extends ArgDef[] = ArgDef[],
  O extends OptDef[] = OptDef[],
> {
  smartSupport?: import("../types").ICommand["smartSupport"];
  primaryCall?: number;
  name: string;
  /** Human-readable description shown in hover tooltips. */
  description?: string;
  args: A;
  opts?: O;
  /** What it gives, for a script to name with `> $name` after the line.
   *  `run` leaves each with `output`. */
  outputs?: OutputDef[];
  /** Its only output was its first argument, `$name`, before it was named
   *  after the line: what becomes of a script that still says so. */
  outputWasFirst?: OutputWasFirst;
  /**
   * The named ways this command refuses to run, raised with `fail` and
   * captured by scripts with `-?!> Name [$field]`. Validated and deeply
   * frozen when the command is defined.
   *
   * Keep the declarations in a separate metadata file (a `defineErrors`
   * call exported from it) and reference them here: the codegen scans a
   * command's source for the first `description: "` / `args: [`, so an
   * error's own description must not appear inside this config literal.
   */
  errors?: E;
  run(
    module: M,
    args: Arguments<A>,
    context: CommandContext<E, O>,
  ): Promise<Task | PassedOn | void>;
  /** Override type-driven completions for specific args or opts by name.
   *  Keys are matched against arg names first, then opt names. */
  completions?: CompletionOverrides;
  /** Whether this command may run inside an atomic batch context
   *  (batch / connect / forward). Default true. A function receives the
   *  parsed args and opts; return true, false, or a string reason. */
  batchable?: BatchableSpec;
  /** The script goes on once its task ended well, and this says when that
   *  is: "until the transfer arrives". It takes the option `async`
   *  (bool), and needs it where nothing is sent before the block is over. */
  waits?: string;
  /** Its block is no batch, but all its calls go out as one transaction
   *  once it is over: a command that waits cannot do it there. */
  sendsTogether?: boolean;
  /** Whether this command opens an atomic batch context around its block
   *  body (`batch`, `connect`, `forward`). Commands nested in that block
   *  with `batchable: false` are rejected. Used by the static analyzer to
   *  find non-batchable commands without executing the script. */
  createsBatchContext?: boolean;
  /** Only available when `VITE_PUBLIC_EXPERIMENTAL` is enabled. */
  experimental?: boolean;
}

/** What is said of a command without outputs that is to name one. */
export const givesNothing = (name: string) =>
  `${name} gives nothing that \`>\` could name. What a call returns can be named only inside a smart block: \`batch !( … )\``;

/** Whether a line may name what its command gives. */
export function checkOutputs(
  { outputCapture }: CommandExpressionNode,
  name: string,
  outputs: readonly OutputDef[] = [],
): void {
  if (!outputCapture) return;
  if (!outputs.length) throw new ErrorException(givesNothing(name));
  if (outputs.at(-1)!.rest || outputCapture.length <= outputs.length) return;
  throw new ErrorException(
    `${name} gives ${outputs.length} value${outputs.length > 1 ? "s" : ""}, and \`>\` names ${outputCapture.length}`,
  );
}

const ASYNC = "async";

/** What a line may name and capture of a command that waits for its task:
 *  how that ends is not known to one that does not wait. */
function checkWaited(
  { outputCapture, errorCaptures = [] }: CommandExpressionNode,
  name: string,
  outputs: readonly OutputDef[] = [],
  errors: object,
  waits: boolean,
  runs: boolean,
): void {
  const refusal = errorCaptures.find(
    ({ timing, errorName }) =>
      timing === "refusal" && errorName && Object.hasOwn(errors, errorName),
  );
  const task = outputs[0]?.name;
  if (refusal && !waits)
    throw new ErrorException(
      `with --async true the line is over before its ${task} can end: capture ${refusal.errorName} in \`wait for $${task}\``,
    );
  if (refusal && !refusal.optional && !runs)
    throw new ErrorException(
      `whether ${name} ends as ${refusal.errorName} is known when the script runs`,
    );
  if (!outputCapture || (waits && runs)) return;
  const known = outputs.filter(({ waited }) => !waited);
  if (outputCapture.length <= known.length) return;
  if (waits)
    throw new ErrorException(
      `what ${name} gives after \`${known.map((o) => `$${o.name}`).join(" ")}\` is known when the script runs`,
    );
  const rest = outputs.filter(({ waited }) => waited);
  throw new ErrorException(
    `with --async true only the task of ${name} can be named: \`wait for $${known[0]?.name} > ${rest.map((o) => `$${o.name}`).join(" ")}\` gives the rest`,
  );
}

export function defineCommand<
  M extends Module,
  const E extends DeclaredErrors = NoDeclaredErrors,
  const A extends ArgDef[] = ArgDef[],
  const O extends OptDef[] = [],
>(config: CommandConfig<M, E, A, O>): ICommand<M, E> {
  const { opts: optDefs = [], run } = config;
  const argDefs = config.args.map((arg) =>
    arg.type === "keyword" && !arg.description
      ? { ...arg, description: `Keyword \`${arg.name}\`` }
      : arg,
  );

  const arityMeta = prepareCommandArity(argDefs);
  const batchableSpec: BatchableSpec =
    config.waits === undefined
      ? (config.batchable ?? true)
      : (_args, given) =>
          given[ASYNC] === true ||
          `${config.name} waits ${config.waits}, and nothing is sent before this block is over: add --async true`;

  // Validated (and deeply frozen) once, when the command is defined: a
  // malformed declaration must not wait for a failing run to be noticed.
  const label = `command "${config.name}"`;
  const errors = normalizeDeclaredErrors(
    config.errors ?? {},
    label,
  ) as NormalizedDeclaredErrorsOf<E>;
  // The normalized block carries the same names and field shapes as `E`
  // (it only fills `fields` in), so it types `fail` exactly. It is also
  // the block `normalizeDeclaredErrors` already validated, which
  // `createFail` re-normalizes for free.
  const fail = createFail<E>(errors as unknown as E, label);

  return {
    async run(module, c, interpreters) {
      if (config.experimental && !isExperimentalEnabled()) {
        throw new ExperimentalDisabledError(
          experimentalDisabledMessage("command", config.name),
        );
      }

      const smartState = interpreters.batchContext?.smartState;
      if (c.returnCapture && !smartState) {
        throw new ErrorException(givesNothing(config.name));
      }
      if (smartState && config.smartSupport?.kind === "incompatible") {
        throw new ErrorException(
          config.smartSupport.reason ??
            `${config.name} cannot run inside a smart batch`,
        );
      }
      checkOutputs(c, config.name, config.outputs);
      const { interpretNode } = interpreters;
      const smartApi = smartState
        ? await import("../onchain/smart")
        : undefined;
      const smartTypes = smartState
        ? await import("../onchain/smart-types")
        : undefined;
      const smartAmounts = smartState
        ? await import("../onchain/smart-amounts")
        : undefined;
      const compileCtx = smartState
        ? (await import("../onchain/assertion")).defaultCompileCtx(
            module,
            interpreters,
          )
        : undefined;
      if (
        smartState &&
        smartTypes!.hasSmartCondition(smartState) &&
        // `def return` depends on the conditions inside its definition only.
        !(config.name === "def" && c.args.length === 1) &&
        (config.smartSupport?.kind !== "runtime" ||
          // Its output is known before the condition is.
          config.outputs?.some((o) => o.type !== "task" && !o.waited))
      )
        throw new ErrorException(
          `command "${config.name}" cannot perform build-time operations inside a runtime conditional`,
        );
      const fieldValue = async (
        node: import("../types").Node,
        runtime = false,
        abiInput = false,
        task = false,
      ) => {
        if (smartApi && runtime)
          return smartApi.interpretSmartValue(compileCtx!, node, abiInput);
        const value = await interpretNode(node, task ? { task } : undefined);
        if (smartTypes?.hasRuntimeValue(value))
          throw new ErrorException(
            "this field requires a build-time value; runtime outputs need a supported command field or an on-chain helper (!)",
          );
        return value;
      };

      // 1-2. Extract trailing block(s) and check argument length. Shared with
      // the static analyzer via `computeCommandArity` so both agree on arity.
      const arity = computeCommandArity(argDefs, c.args, arityMeta);
      const astArgs = arity.astArgs;
      const blockNodes = arity.blockNodes;

      for (const { block, definition } of commandBlockArguments(
        argDefs,
        c.args,
      )) {
        if (block.smart && !definition?.supportsSmartBlock)
          throw new ErrorException(
            unsupportedSmartBlockMessage(config.name, definition?.name),
          );
      }

      if (arity.missingBlockName) {
        throw new ErrorException(
          `<${arity.missingBlockName}> must be a block expression`,
        );
      }

      if (arity.isError) {
        throw new ErrorException(
          buildArgsLengthErrorMsg(arity.effectiveArgCount, arity.comparison),
        );
      }

      // 3. Check options. Experimental opts stay in the valid list so the
      // dedicated error below fires instead of "unknown option".
      if (!isExperimentalEnabled()) {
        const usedExperimental = optDefs.find(
          (o) => o.experimental && c.opts?.some((op) => op.name === o.name),
        );
        if (usedExperimental) {
          throw new ExperimentalDisabledError(
            experimentalDisabledMessage("option", usedExperimental.name),
          );
        }
      }
      checkOpts(
        c,
        optDefs.map((o) => o.name),
      );

      // 4. Interpret arguments by type. A cursor walks astArgs so optional
      // special-typed defs whose node doesn't match are skipped without
      // consuming it, letting later defs shift left (e.g.
      // `loop [variable] <connector> <value> <block>`).
      // Field names belong to the module, including "constructor".
      const parsedArgs: Record<string, unknown> = Object.create(null);
      const syntax = new Set<string>();
      let blockIdx = 0;
      let cursor = 0;
      for (let i = 0; i < argDefs.length; i++) {
        const def = argDefs[i];

        if (def.lazy) {
          parsedArgs[def.name] = def.rest
            ? astArgs.slice(cursor)
            : astArgs[cursor];
          cursor = def.rest ? astArgs.length : cursor + 1;
          continue;
        }
        if (isSpecialType(def.type)) {
          const blockForThis = typeIncludes(def.type, "block")
            ? blockNodes[blockIdx++]
            : undefined;
          const extracted = extractSpecialArg(
            def,
            astArgs[cursor],
            blockForThis,
          );
          if (extracted.ok) {
            syntax.add(def.name);
            parsedArgs[def.name] = extracted.value;
            const fromBlock =
              blockForThis !== undefined && extracted.value === blockForThis;
            if (!fromBlock) cursor++;
            continue;
          }
          if (def.optional) continue;
          if (!Array.isArray(def.type)) {
            const typeLabel = def.type === "variable" ? "$variable" : def.type;
            throw new ErrorException(`<${def.name}> must be a ${typeLabel}`);
          }
        }

        // All other types (or unmatched union fallthrough): auto-interpret
        if (def.rest) {
          const restNodes = astArgs.slice(cursor);
          const abiInput = !!findAbiArgForRest(argDefs, i);
          parsedArgs[def.name] = await evaluateAll(
            interpreters,
            restNodes,
            (node) => fieldValue(node, def.runtime, abiInput),
          );
          cursor = astArgs.length;
        } else if (astArgs[cursor]) {
          parsedArgs[def.name] = await fieldValue(
            astArgs[cursor],
            def.runtime,
            false,
            typeIncludes(def.type, "task"),
          );
          cursor++;
        }
      }

      if (cursor < astArgs.length) {
        throw new ErrorException(
          `too many arguments: expected at most ${cursor}, got ${astArgs.length}`,
        );
      }

      if (smartState) {
        for (const def of argDefs) {
          const value = parsedArgs[def.name];
          if (def.runtime && def.snapshot && smartTypes!.isRuntimeValue(value))
            parsedArgs[def.name] = await smartState.snapshot(
              compileCtx!,
              value,
            );
        }
      }
      validateFields(argDefs, parsedArgs, module.types, "command", syntax);

      // 7. Interpret and validate options
      const parsedOpts: Record<string, unknown> = Object.create(null);
      for (const optDef of optDefs) {
        if (optDef.type === "expression") {
          parsedOpts[optDef.name] = c.opts.find(
            (o) => o.name === optDef.name,
          )?.value;
          continue;
        }
        if (optDef.type === "variable") {
          const option = c.opts.find((o) => o.name === optDef.name);
          if (!option) continue;
          if (option.value.type !== NodeType.VariableIdentifier) {
            throw new ErrorException(`--${optDef.name} requires a $variable`);
          }
          const extracted = extractSpecialArg(
            { name: optDef.name, type: "variable" },
            option.value,
            undefined,
          );
          if (!extracted.ok)
            throw new ErrorException(`--${optDef.name} requires a $variable`);
          parsedOpts[optDef.name] = extracted.value;
          continue;
        }
        // A word of the command, such as `keep`, is known here in a smart
        // batch too, as it is for an argument.
        const word = c.opts.find((o) => o.name === optDef.name)?.value;
        if (
          word?.type === NodeType.Bareword &&
          [optDef.type].flat().includes("command")
        ) {
          parsedOpts[optDef.name] = word.value;
          continue;
        }
        const value = await getOptValue(c, optDef.name, (node) =>
          fieldValue(node, optDef.runtime),
        );
        if (optDef.runtime && smartTypes?.hasRuntimeValue(value)) {
          parsedOpts[optDef.name] =
            optDef.snapshot && smartState && smartTypes.isRuntimeValue(value)
              ? await smartState.snapshot(compileCtx!, value)
              : value;
          continue;
        }
        if (value !== undefined) {
          const label = `--${optDef.name}`;
          const coerced = wholeArg(
            coerceArgType(value, optDef.type),
            optDef,
            label,
          );
          validateArgType(label, coerced, optDef.type, module.types);
          parsedOpts[optDef.name] = coerced;
        }
      }

      // 8. Enforce batch compatibility before the user's run function, so
      // non-batchable commands can't mutate interpreter state (e.g. switch
      // changing the active chain) before being rejected.
      const apart =
        interpreters.batchContext ?? (config.waits && interpreters.carried);
      if (apart) {
        const batchable = batchableSpec;
        const verdict =
          typeof batchable === "function"
            ? batchable(parsedArgs, parsedOpts)
            : batchable;
        if (verdict !== true) {
          throw new ErrorException(
            typeof verdict === "string"
              ? verdict
              : `command "${config.name}" cannot be used inside ${interpreters.batchContext?.name ?? "this block"}`,
          );
        }
      }

      const waits = config.waits !== undefined && parsedOpts[ASYNC] !== true;
      if (config.waits !== undefined)
        checkWaited(
          c,
          config.name,
          config.outputs,
          errors,
          waits,
          interpreters.simulation || interpreters.actionCallback !== undefined,
        );

      // 9. Call user's run function
      const invoke = async (): Promise<Action[] | void> => {
        prepareFields(argDefs, parsedArgs);
        for (const def of optDefs)
          if (def.name in parsedOpts)
            parsedOpts[def.name] = argument(def, parsedOpts[def.name]);
        const given = new Map<string, Value[]>();
        const output = (name: string, value: Data | Live | TaskReference) => {
          const def = config.outputs?.find((o) => o.name === name);
          if (!def)
            throw new ErrorException(`${config.name} declares no "${name}"`);
          const values =
            value instanceof TaskReference
              ? [asTask(value.plain() ?? text(value.id), value)]
              : def.rest
                ? (value as Data[])
                : [value];
          given.set(name, values);
          if (interpreters.outputs)
            interpreters.outputs.values = (config.outputs ?? []).flatMap(
              (o) => given.get(o.name) ?? [],
            );
        };
        const result = await run(module as M, parsedArgs as Arguments<A>, {
          opts: parsedOpts as Options<O>,
          fail,
          node: c,
          interpreters,
          report: interpreters.report ?? silentReport,
          output,
          waits,
        });
        if (smartApi && c.outputCapture && config.outputs && !given.size)
          throw new ErrorException(
            `${config.name} gives nothing to name in a smart batch`,
          );
        // What is computed on-chain is kept before the command's calls.
        if (smartTypes && c.outputCapture)
          for (const [name, values] of given)
            if (values.some(smartTypes.hasRuntimeValue))
              output(
                name,
                (await smartAmounts!.snapshotSmartValue(
                  module,
                  config.outputs?.find((o) => o.name === name)?.rest
                    ? values
                    : values[0],
                )) as Data,
              );
        if (!result || !(returned in result)) return result as Action[] | void;
        const task = result as ReturnedTask;
        const actions = await task[returned]();
        const held = task.held?.();
        if (held && interpreters.outputs)
          interpreters.outputs.after = async (report) => {
            const values = await taskValues(
              held,
              await task.hold!(report),
              (refusal, why) => fail(refusal as never, why as never),
            );
            held.kind.outputs?.forEach(({ name }, i) => {
              if (values[i] !== undefined) output(name, values[i]);
            });
          };
        return actions;
      };
      const result = smartApi
        ? await smartApi.withSmartCompileContext(module, compileCtx!, invoke)
        : await invoke();
      if (smartState) {
        await smartState.append(module, c, {
          actions: result ?? [],
          primaryCall: config.primaryCall,
        });
        if (smartState.plan.steps.length)
          interpreters.batchContext!.hasActions = true;
        return;
      }
      return result;
    },

    smartSupport: config.smartSupport,
    primaryCall: config.primaryCall,
    argDefs,
    optDefs,
    ...(config.outputs ? { outputs: config.outputs } : {}),
    outputWasFirst: config.outputWasFirst,
    errors,
    completions: config.completions,
    description: config.description,
    waits: config.waits,
    sendsTogether: config.sendsTogether,
    batchable: config.waits === undefined ? config.batchable : batchableSpec,
    createsBatchContext: config.createsBatchContext,
    experimental: config.experimental,
  };
}
