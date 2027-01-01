import type {
  Action,
  ActionOutcome,
  ArrayExpressionNode,
  BarewordNode,
  BatchContext,
  BlockExpressionNode,
  CallExpressionNode,
  CommandExpressionNode,
  CommandReport,
  Data,
  DestructurePatternNode,
  DestructureSlot,
  HelperFunctionNode,
  IModuleConstructor,
  ImportValue,
  Module,
  ModuleContext,
  Node,
  NodesInterpreters,
  Value,
} from "@evmcrispr/sdk";
import {
  abiBindingKey,
  abiResult,
  asTask,
  type BindingsManager,
  BindingsSpace,
  bytes,
  ControlFlowSignal,
  checkConfigAccess,
  coerceAbiArgs,
  ErrorException,
  EvmlModule,
  ExitSignal,
  fetchAbi,
  HelperFunctionError,
  isBatchedAction,
  isTagged,
  isTransactionAction,
  NodeType,
  Num,
  parseConfigVarName,
  readConfigValue,
  taskOf,
  tupleNames,
} from "@evmcrispr/sdk";
import type {
  ActionReport,
  DeclaredError,
  DeclaredErrorEntry,
  ErrorCaptureNode,
  EventCaptureNode,
  InterpretOptions,
  LiteralExpressionNode,
  ModuleData,
  NamedArgNode,
  NodeInterpreter,
  NodesInterpreter,
  NumericLiteralNode,
  ProvenanceFrame,
  SourcePlace,
  TxCaptureNode,
  VariableIdentifierNode,
} from "@evmcrispr/sdk/host";
import {
  applyDestructure,
  CommandError,
  captureListRequiresFailure,
  ExpressionError,
  hostValue,
  isTxHash,
  NodeError,
  noPlainFormMessage,
  notePreparedTransaction,
  outputAtEnd,
  resolveCommand,
  resolveErrorCaptures,
  resolveEventCaptures,
  resolveHelper as resolveHelperFn,
  setBoolVarsFalse,
  silentReport,
  toValue,
} from "@evmcrispr/sdk/host";
import {
  hasRuntimeValue,
  isRuntimeValue,
  type Live,
} from "@evmcrispr/sdk/onchain";
import {
  applyValueLens,
  assignInScope,
  type SmartLoopFrame,
} from "@evmcrispr/sdk/onchain/compiler";
import type { Abi, AbiFunction, Address, Log, PublicClient } from "viem";
import { isAddress, parseAbiItem } from "viem";
import {
  captureStructureIssues,
  runsBlockInline,
  splitByTiming,
} from "../errors/captureStructure";
import {
  capturableDeclaredCause,
  checkCaptureNames,
  collectLineDeclaredErrors,
} from "../errors/declarations";
import { literalNumber, literalString } from "../literals";
import { unmarkedLiveMessage } from "../parsers/outputs";
import { slotNames } from "../slots";
import { runtimeDeclarationLookup } from "./declarations";
import { CommandBox } from "./definition-box";
import type { EntryRegistry } from "./entries";
import type { NameRegistry } from "./names";
import { linkPlan, type OutcomeRegistry, receiptHashes } from "./outcomes";
import { createReport } from "./report";
import {
  locateCommand,
  locateHelper,
  type ResolutionInput,
} from "./resolution";
import { createCommandReport } from "./task";

const { ABI, USER, CACHE } = BindingsSpace;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Inputs the unified interpreter needs from the surrounding runtime.
 *
 * `resolveHelper` / `resolveCommand` / `resolveCallExpression` /
 * `resolveBlockExpression` are the seams between the pure interpreter and
 * its caller. Execution mode wires them to module-aware implementations
 * that throw on failure; prewarm/hover wire them to lighter-weight ones
 * that return `undefined` on cache miss.
 */
export interface InterpretCtx {
  /** Bindings available for variable lookups, ABI lookups, etc. */
  bindings: BindingsManager;

  /** Active chain id (0 if none). Used for helper cache keys. */
  chainId: number;
  /** Active client (undefined if none). Resolvers may consult it. */
  client: PublicClient | undefined;

  /** When set, helper invocations are memoized into this BindingsManager's
   *  CACHE space. Execution-mode contexts leave this undefined. */
  helperCache?: BindingsManager;

  /** `"throw"` (execution) propagates errors; `"undefined"` (prewarm/hover)
   *  swallows them and returns `undefined` from the interpreter. */
  onError: "throw" | "undefined";

  /** Resolve a helper invocation. Receives the original node and the live
   *  interpreters so the helper can recursively interpret its own args. */
  resolveHelper: (
    h: HelperFunctionNode,
    interpreters: NodesInterpreters,
    options?: any,
  ) => Promise<any>;

  /** Whether what is beside a helper is evaluated one after another, and not
   *  at once: it may point the script at another chain, or has a scope. */
  runsAlone?: (h: HelperFunctionNode) => boolean;

  /** Resolve a command invocation. Required for execution; omit in prewarm
   *  (the walker handles the small set of commands it cares about). */
  resolveCommand?: (
    c: CommandExpressionNode,
    interpreters: NodesInterpreters,
    options?: any,
  ) => Promise<any>;

  /** Resolve an inline contract `CallExpression`. Required for execution. */
  resolveCallExpression?: (
    n: CallExpressionNode,
    evaluate: (nodes: Node[]) => Promise<Value[]>,
    options?: Partial<InterpretOptions>,
  ) => Promise<Value | undefined>;

  /** Resolve a `BlockExpression`. Required when block bodies need to be
   *  interpreted (execution and DEF-style commands). */
  resolveBlockExpression?: (
    n: BlockExpressionNode,
    interpreters: NodesInterpreters,
    options?: any,
  ) => Promise<any>;

  /** Optional execution hook fired before a command is interpreted. */
  notifyLine?: (line: number | null, command: string) => void;
}

// ---------------------------------------------------------------------------
// Cache key
// ---------------------------------------------------------------------------

/** A helper can observe a number's checked type, unit and exact fraction,
 *  even when all three give the same displayed text. */
function cacheIdentity(v: Value): unknown {
  if (v instanceof Num)
    return [
      "Num",
      typeof hostValue(v),
      v.signed,
      String(v.unit),
      v.toFractionString(),
    ];
  if (typeof v === "boolean") return v;
  if (Array.isArray(v)) return ["Array", tupleNames(v), v.map(cacheIdentity)];
  if (isRuntimeValue(v))
    throw new ErrorException("Live values cannot be cached at build time");
  return [v.kind, v.value];
}

/** Structural encoding keeps argument names and nested list boundaries
 * independent of punctuation that may appear inside a string. */
export function helperCacheKey(
  name: string,
  resolvedArgs: unknown[],
  chainId: number,
  module?: string,
  argNames?: (string | undefined)[],
  words?: boolean[],
  byteLiterals?: boolean[],
): string {
  const qualified = module ? `${module}:${name}` : name;
  const parts = resolvedArgs.map((value, i) => [
    argNames?.[i],
    words?.[i] ?? false,
    byteLiterals?.[i] ?? false,
    cacheIdentity(toValue(value)),
  ]);
  return `helper:${chainId}:${qualified}:${JSON.stringify(parts)}`;
}

// ---------------------------------------------------------------------------
// Synthetic-node helpers (used by prewarm/hover modes that pre-resolve args)
// ---------------------------------------------------------------------------

/** Build a `HelperFunctionNode` whose args are already-resolved values
 *  wrapped in `StringLiteral` nodes — named args keep their `NamedArg`
 *  wrapper (with the resolved value inside) so the binder still sees the
 *  name, and the args `words` marks stay barewords, since only those can be
 *  the operators of an expression. Bare hex literals keep their numeric
 *  comparison rules. Combine with `passthroughInterpreters` so the helper's
 *  `interpretNode(arg)` calls just unwrap the value. */
export function syntheticHelperNode(
  name: string,
  resolvedArgs: unknown[],
  module?: string,
  argNames?: (string | undefined)[],
  words?: boolean[],
  byteLiterals?: boolean[],
): HelperFunctionNode {
  return {
    type: NodeType.HelperFunctionExpression,
    ...(module ? { module } : {}),
    name,
    args: resolvedArgs.map((value, i) => {
      const type = words?.[i]
        ? NodeType.Bareword
        : byteLiterals?.[i]
          ? NodeType.BytesLiteral
          : NodeType.StringLiteral;
      const literal = { type, value } as any;
      const argName = argNames?.[i];
      return argName
        ? ({ type: NodeType.NamedArg, name: argName, value: literal } as any)
        : literal;
    }),
  };
}

const passthroughValue = (n: Node): any =>
  n.type === NodeType.NamedArg
    ? ((n as NamedArgNode).value as any).value
    : (n as any).value;

/** Interpreters that just return a node's `value` (unwrapping NamedArg
 *  wrappers). Used to feed pre-resolved synthetic nodes into helpers
 *  without re-interpreting. */
export const passthroughInterpreters: NodesInterpreters = {
  interpretNode: async (n: Node) => passthroughValue(n),
  interpretNodes: async (nodes: Node[]) => nodes.map(passthroughValue),
};

// ---------------------------------------------------------------------------
// Interpreter
// ---------------------------------------------------------------------------

const {
  AddressLiteral,
  BoolLiteral,
  BytesLiteral,
  NumberLiteral,
  StringLiteral,
  ArrayExpression,
  DestructurePattern,
  BlockExpression,
  CommandExpression,
  CallExpression,
  HelperFunctionExpression,
  Bareword,
  VariableIdentifier,
  NamedArg,
  Signature,
} = NodeType;

/** Every expression returns an EVML value.
 * Commands, blocks and signatures never become EVML values. */
export function createInterpreter(ctx: InterpretCtx) {
  async function interpretValues(
    nodes: Node[],
    options?: Partial<InterpretOptions>,
  ): Promise<Value[]> {
    return evaluateAll(nodes, async (node) => {
      const item = await interpretValue(node, options);
      if (item === undefined) panic(node, "expected a value");
      return item;
    });
  }

  async function interpretValue(
    n: Node,
    options?: Partial<InterpretOptions>,
  ): Promise<Value | undefined> {
    try {
      switch (n.type) {
        case AddressLiteral:
        case BoolLiteral:
        case BytesLiteral:
        case StringLiteral:
        case NumberLiteral:
          return toValue(interpretLiteral(n as LiteralExpressionNode));
        case ArrayExpression: {
          const elements = (n as ArrayExpressionNode).elements;
          if (!elements.some((el) => el.type === NamedArg))
            return await interpretValues(elements, options);
          if (!elements.every((el) => el.type === NamedArg))
            throw new ErrorException(
              "arrays cannot mix record entries (name:value) with positional elements",
            );
          const entries = elements as NamedArgNode[];
          const items = await interpretValues(
            entries.map((entry) => entry.value),
            options,
          );
          return entries.map((entry, i) => [toValue(entry.name), items[i]]);
        }
        case DestructurePattern:
          return await interpretDestructurePattern(
            n as DestructurePatternNode,
            ctx,
          );
        case CallExpression:
          if (!ctx.resolveCallExpression)
            return onUnsupported(n, ctx, "CallExpression");
          return await ctx.resolveCallExpression(
            n as CallExpressionNode,
            (nodes) => interpretValues(nodes, options),
            options,
          );
        case HelperFunctionExpression: {
          const value = await interpretHelperFunction(
            n as HelperFunctionNode,
            ctx,
            interpreters,
            options,
          );
          return value === undefined ? undefined : toValue(value);
        }
        case Bareword:
          return toValue((n as BarewordNode).value);
        case VariableIdentifier:
          return interpretVariableIdentifier(
            n as VariableIdentifierNode,
            ctx,
            options,
          );
        case NamedArg:
          return await interpretValue((n as NamedArgNode).value, options);
        default:
          return onUnsupported(n, ctx, n.type);
      }
    } catch (err) {
      if (ctx.onError === "throw") throw err;
      return undefined;
    }
  }

  const interpretNode: NodeInterpreter = async (n, options) => {
    try {
      switch (n.type) {
        case Signature:
          return n.value;
        case BlockExpression:
          if (!ctx.resolveBlockExpression)
            return onUnsupported(n, ctx, "BlockExpression");
          return await ctx.resolveBlockExpression(
            n as BlockExpressionNode,
            interpreters,
            options,
          );
        case CommandExpression:
          if (!ctx.resolveCommand)
            return onUnsupported(n, ctx, "CommandExpression");
          ctx.notifyLine?.(
            n.loc?.start.line ?? null,
            (n as CommandExpressionNode).name,
          );
          return await ctx.resolveCommand(
            n as CommandExpressionNode,
            interpreters,
            options,
          );
        default: {
          return await interpretValue(n, options);
        }
      }
    } catch (err) {
      if (ctx.onError === "throw") throw err;
      return undefined;
    }
  };

  /** Whether a helper anywhere in `node` runs alone. */
  const hasAlone = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(hasAlone);
    if (typeof node !== "object" || node === null) return false;
    const { type } = node as Node;
    if (
      type === NodeType.HelperFunctionExpression &&
      ctx.runsAlone?.(node as HelperFunctionNode)
    )
      return true;
    return Object.entries(node).some(
      ([key, value]) => key !== "loc" && hasAlone(value),
    );
  };

  /** All at once, unless one of them runs alone: the current chain and the
   *  current scope are one for the whole script. */
  const evaluateAll = async <N extends Node, T>(
    nodes: readonly N[],
    evaluate: (n: N) => Promise<T>,
  ): Promise<T[]> => {
    if (nodes.length < 2 || !ctx.runsAlone || !hasAlone(nodes))
      return Promise.all(nodes.map((n) => evaluate(n)));
    const values: T[] = [];
    for (const n of nodes) values.push(await evaluate(n));
    return values;
  };

  const interpretNodes: NodesInterpreter = async (
    nodes,
    sequentially = false,
    options,
  ) => {
    if (sequentially) {
      const results: any[] = [];
      for (const n of nodes) {
        const r = await interpretNode(n, options);
        if (Array.isArray(r)) results.push(...r);
        else results.push(r);
      }
      return results;
    }
    return evaluateAll(nodes, (n) => interpretNode(n, options));
  };

  const interpreters: NodesInterpreters = {
    interpretNode,
    interpretNodes,
    evaluateAll,
  };
  return { ...interpreters, interpretValue };
}

function onUnsupported(n: Node, ctx: InterpretCtx, label: string): undefined {
  if (ctx.onError === "throw") {
    panic(n, `unknown ${label} node found`);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Per-node bodies (lifted unchanged from the legacy interpreter)
// ---------------------------------------------------------------------------

function interpretLiteral(n: LiteralExpressionNode): unknown {
  switch (n.type) {
    case NodeType.AddressLiteral:
    case NodeType.BoolLiteral:
    case NodeType.BytesLiteral:
      return n.value;
    case NodeType.StringLiteral:
      return literalString(n.value);
    case NodeType.NumberLiteral:
      return literalNumber(n as NumericLiteralNode);
    default:
      panic(n, "unknown literal expression node");
  }
}

async function interpretDestructurePattern(
  n: DestructurePatternNode,
  ctx: InterpretCtx,
): Promise<Value[]> {
  const resolveSlot = async (slot: DestructureSlot): Promise<Value> => {
    if (slot === null)
      panic(n, '"_" skips a value that is assigned, and this list is a value');
    if (Array.isArray(slot)) return Promise.all(slot.map(resolveSlot));
    const binding = readVariable(slot, ctx);
    if (hasRuntimeValue(binding))
      panic(
        n,
        "runtime return values require a supported smart-command argument or an on-chain helper (!)",
      );
    if (binding !== undefined) return binding;
    panic(n, `${slot} not defined`);
  };
  return Promise.all(n.slots.map(resolveSlot));
}

function readVariable(name: string, ctx: InterpretCtx): Value | undefined {
  return ctx.bindings.getBinding(name, USER)?.value ?? undefined;
}

function interpretVariableIdentifier(
  n: VariableIdentifierNode,
  ctx: InterpretCtx,
  options?: InterpretOptions,
): Value {
  // Config variables (`$mod:key`): declared-key + access checks, then the
  // set value or the declared default.
  const cfg = parseConfigVarName(n.value);
  if (cfg) {
    try {
      const def = checkConfigAccess(
        ctx.bindings,
        cfg.module,
        cfg.key,
        options?.origin,
        "read",
      );
      if (def.sensitive && ctx.helperCache)
        throw new ErrorException("credential unavailable in an editor preview");
      const value = readConfigValue(ctx.bindings, cfg.module, cfg.key, {
        chainId: ctx.chainId,
      });
      if (value !== undefined) return toValue(value);
    } catch (err) {
      panic(n, (err as Error).message, err);
    }
    panic(n, `${n.value} is not set and has no default`);
  }

  const binding = readVariable(n.value, ctx);
  if (hasRuntimeValue(binding))
    panic(
      n,
      "runtime return values require a supported smart-command argument or an on-chain helper (!)",
    );
  const task = taskOf(binding);
  if (task) {
    const plain = task.plain();
    if (plain !== undefined) return asTask(plain, task);
    if (!options?.task)
      panic(
        n,
        `${n.value} has no value yet: the ${task.kind.noun} is known by a receipt, and it was not sent`,
      );
  }
  if (binding !== undefined) return binding;
  panic(n, `${n.value} not defined`);
}

async function interpretHelperFunction(
  h: HelperFunctionNode,
  ctx: InterpretCtx,
  interpreters: NodesInterpreters,
  options?: any,
): Promise<any> {
  // No cache: just dispatch. Execution path stays byte-identical.
  if (!ctx.helperCache)
    return await ctx.resolveHelper(h, interpreters, options);

  // Cached path: try to pre-resolve args. If any arg is unresolvable
  // (variable not bound, helper that needs RPC during prewarm, ...) we skip
  // the cache entirely and let the resolver decide what to do.
  // Named args resolve to their value; their name travels alongside so the
  // cache key and the synthetic node both keep the named structure.
  const argNames = h.args.map((a) =>
    a.type === NodeType.NamedArg ? (a as NamedArgNode).name : undefined,
  );
  let resolvedArgs: unknown[] | undefined;
  try {
    resolvedArgs = await interpreters.interpretNodes(h.args);
  } catch {
    return await ctx.resolveHelper(h, interpreters);
  }

  if (!resolvedArgs || resolvedArgs.some((v) => v === undefined)) {
    return await ctx.resolveHelper(h, interpreters);
  }

  const words = h.args.map((a) => a.type === NodeType.Bareword);
  const byteLiterals = h.args.map((a) => a.type === NodeType.BytesLiteral);
  // The same spelling can refer to a different helper after editing a
  // load. A script-defined module must never use a registry result.
  const imported = h.module
    ? undefined
    : ctx.bindings.getBindingValue(`@${h.name}`, BindingsSpace.IMPORT);
  const namespace = h.module ?? imported?.module;
  const owner = namespace ?? "std";
  const config: unknown[] = [];
  // A helper can read its own config and resolve symbols via std's list.
  for (const name of owner === "std" ? ["std"] : ["std", owner]) {
    const data = ctx.bindings.getBindingValue(name, BindingsSpace.MODULE);
    if (data?.synthetic) return undefined;
    for (const def of data?.configs ?? []) {
      const identifier = `$${name}:${def.name}`;
      const binding = ctx.bindings.getBinding(identifier, USER);
      if (!binding) continue;
      if (def.sensitive) {
        config.push([identifier]);
        continue;
      }
      if (binding.value == null) return undefined;
      config.push([identifier, cacheIdentity(binding.value)]);
    }
  }
  const base = helperCacheKey(
    imported?.name ?? h.name,
    resolvedArgs,
    ctx.chainId,
    namespace,
    argNames,
    words,
    byteLiterals,
  );
  const key = config.length ? `${base}:${JSON.stringify(config)}` : base;
  const cached = ctx.helperCache.getBindingValue(key, CACHE);
  if (cached !== undefined) return cached;

  // Invoke helper with the pre-resolved args via the synthetic-node trick so
  // the helper's `interpretNode(arg)` calls just unwrap them — no double
  // execution of arg sub-trees.
  const synthetic = syntheticHelperNode(
    h.name,
    resolvedArgs,
    h.module,
    argNames,
    words,
    byteLiterals,
  );
  const result = await ctx.resolveHelper(synthetic, passthroughInterpreters);
  if (result !== undefined) {
    ctx.helperCache.setBinding(
      key,
      toValue(result),
      CACHE,
      false,
      undefined,
      true,
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// Execution-mode resolver builders
// ---------------------------------------------------------------------------

/** Wrap interpreters so `batchContext` and `origin` implicitly propagate
 *  into every nested `interpretNode`/`interpretNodes` call (command args,
 *  helper args, nested blocks). Explicit per-call options still take
 *  precedence, so a nested batch-context opener (e.g. `connect` inside
 *  `batch`) or a module-def entry can set its own values. */
function withInheritedOptions(
  interpreters: NodesInterpreters,
  options:
    | Pick<
        InterpretOptions,
        | "batchContext"
        | "carried"
        | "origin"
        | "simulation"
        | "provenance"
        | "box"
      >
    | undefined,
): NodesInterpreters {
  const batchContext = options?.batchContext;
  const carried = options?.carried;
  const origin = options?.origin;
  const simulation = options?.simulation;
  const provenance = options?.provenance;
  const box = options?.box;
  if (
    !batchContext &&
    !carried &&
    !origin &&
    !simulation &&
    !provenance &&
    !box
  )
    return interpreters;
  const inherited: Pick<
    InterpretOptions,
    "batchContext" | "carried" | "origin" | "simulation" | "provenance" | "box"
  > = {};
  if (batchContext) inherited.batchContext = batchContext;
  if (carried) inherited.carried = carried;
  if (origin) inherited.origin = origin;
  if (simulation) inherited.simulation = simulation;
  if (provenance) inherited.provenance = provenance;
  if (box) inherited.box = box;
  return {
    ...interpreters,
    interpretNode: (n, options) =>
      interpreters.interpretNode(n, { ...inherited, ...options }),
    interpretNodes: (nodes, sequentally, options) =>
      interpreters.interpretNodes(nodes, sequentally, {
        ...inherited,
        ...options,
      }),
    ...inherited,
  };
}

/** Inputs needed to resolve a helper / command / call against a live set
 *  of module instances (execution mode). All sources of state are getters
 *  so the resolvers see the latest `std` / modules across `interpret()`
 *  invocations (which rebuild `#std`). */
export interface ExecutionResolversInput extends ResolutionInput {
  /** Used by `CallExpression` to look up a client. Throws if none. */
  getClient: () => Promise<PublicClient>;
  /** A line that already asked a wallet or sent a transaction cannot refuse. */
  dispatchCount: () => number;
  /** A complete action of a run that sends none. */
  onPrepared: (action: Action) => void;
  /** Captures wrapper, fired after a command produces actions. `revert`
   *  is the line's revert-capture family (`-!>`, `-?!>`): the only error
   *  captures that observe the send itself. */
  executeWithCaptures: (
    c: CommandExpressionNode,
    res: Action[] | void,
    actionCallback: ActionCallback | undefined,
    revert: ErrorCaptureNode[],
    simulated?: boolean,
    /** A definition's earlier failure, or where an inline dispatch collects
     *  the settled results of its actions. */
    sent?: { failed?: FailedSend; results?: unknown[] },
    /** The line reverted and captured it; `first` when nothing of it was
     *  sent before. */
    onRevert?: (first: boolean) => void,
  ) => Promise<Action[] | void>;
  /** Getters: the registries are replaced at the start of every run. */
  outcomes: () => OutcomeRegistry;
  entries: () => EntryRegistry;
  /** What commands said of their actions. */
  names: () => NameRegistry;
  /** Where the script says a node: undefined for one of a module's file. */
  placeOf: (node: Node) => SourcePlace | undefined;
  /** True when sends reach a host (an action callback exists at top level). */
  realRun: () => boolean;
  previewWallet?: NodesInterpreters["previewWallet"];
}

type ActionCallback = (
  action: Action,
  report?: ActionReport,
) => Promise<unknown>;

/** Runs one helper call with a report of its own. */
function withReport<T>(
  input: ResolutionInput,
  module: Module,
  interpreters: NodesInterpreters,
  run: (interpreters: NodesInterpreters) => Promise<T>,
): Promise<T> {
  const entries = input.entries?.();
  if (!entries) return run(interpreters);
  return entries.during((busy) =>
    run({
      ...interpreters,
      report: {
        // A helper is not given what only a command may open.
        ...silentReport,
        ...createReport({ entries, module, busy }),
        simulation: interpreters.simulation === true,
      },
    }),
  );
}

export function makeExecutionResolveHelper(
  input: ResolutionInput,
): InterpretCtx["resolveHelper"] {
  return async (h, rawInterpreters, options) => {
    const interpreters = withInheritedOptions(rawInterpreters, options);

    try {
      const target = locateHelper(h, input);
      if (target.kind === "missing")
        panic(h, h.wasOnchain ? noPlainFormMessage(h) : target.message);
      switch (target.kind) {
        case "def":
          // A `def @name!` is an on-chain definition: its body compiles to
          // calldata and has no off-chain face. Module `!` helpers are
          // stopped by defineHelper's own guard, but a def reaches here
          // without passing through it, so the check belongs here too.
          if (h.name.endsWith("!")) {
            panic(
              h,
              `@${h.name} evaluates on-chain and is only valid inside an on-chain expression`,
            );
          }
          return await target.def.run(input.std(), h, interpreters);
        case "constant":
          return target.value;
        case "module": {
          // The module dispatches on the node's local name.
          const localNode =
            target.localName === h.name ? h : { ...h, name: target.localName };
          const { module } = target;
          return await withReport(input, module, interpreters, (own) =>
            module.interpretHelper(localNode, own),
          );
        }
      }
    } catch (err) {
      if (err instanceof NodeError) throw err;
      panic(h, (err as Error).message, err);
    }
  };
}

function hasAnyCaptures(c: CommandExpressionNode): boolean {
  return (
    (c.eventCaptures?.length ?? 0) > 0 ||
    (c.errorCaptures?.length ?? 0) > 0 ||
    (c.txCaptures?.length ?? 0) > 0
  );
}

export function makeExecutionResolveCommand(
  input: ExecutionResolversInput,
): InterpretCtx["resolveCommand"] {
  const lookup = runtimeDeclarationLookup(input);

  // Declared refusals that already reached a command boundary. A refusal
  // raised inside a block is the inner line's failure: once that line's
  // catch has seen it, no outer line may capture it — even though the
  // wrapper it travels in (a helper's location error) is not a
  // `CommandError`, which is the boundary `capturableDeclaredCause` stops
  // at on its own.
  const observed = new WeakSet<DeclaredError>();
  const prepared = new WeakSet<Action>();

  return async (written, rawInterpreters, options) => {
    const target = locateCommand(written, input);
    if (target.kind === "missing") panic(written, target.message);
    const schema =
      target.kind === "module"
        ? await resolveCommand(target.module.commands[target.localName])
        : undefined;
    let c = written;
    if (schema) {
      try {
        c = outputAtEnd(written, schema).line;
      } catch (err) {
        panic(written, (err as Error).message, err);
      }
    }
    const actionCallback: ActionCallback | undefined = options?.actionCallback;
    const simulated = options?.simulation === true;
    const batchContext: BatchContext | undefined = options?.batchContext;
    // The two capture families observe different phases of the line:
    // refusals (`=!>`, `=?!>`) the failure of the line before anything is
    // sent, reverts (`-!>`, `-?!>`) the outcome of its own transaction.
    const { refusal, revert } = splitByTiming(
      (c.errorCaptures ?? []) as ErrorCaptureNode[],
    );
    const smart = batchContext?.smartState;
    const loopCheckpoint: {
      frame: SmartLoopFrame;
      active: Live | undefined;
      iteration: Live | undefined;
      runtimeControl: boolean | undefined;
    }[] = [];
    for (let frame = smart?.loop; frame; frame = frame.parent)
      loopCheckpoint.push({
        frame,
        active: frame.active,
        iteration: frame.iteration,
        runtimeControl: frame.runtimeControl,
      });
    const checkpoint =
      smart || refusal.length
        ? {
            steps: smart?.plan.steps.length ?? 0,
            captures: smart?.plan.captures.length ?? 0,
            crossChain: smart?.plan.crossChain,
            hasActions: batchContext?.hasActions ?? false,
            calls: batchContext?.route?.calls.length ?? 0,
            restoreBindings: input.bindings.checkpointUserBindings(),
          }
        : undefined;
    const dispatchCount = input.dispatchCount();
    const reservations =
      checkpoint || (actionCallback && revert.length)
        ? { ...input.std().nonces }
        : undefined;
    const restoreReservations = () => {
      if (!reservations) return;
      const nonces = input.std().nonces;
      for (const key of Object.keys(nonces)) delete nonces[key];
      Object.assign(nonces, reservations);
    };
    if (
      smart &&
      ((c.eventCaptures?.length ?? 0) > 0 || (c.txCaptures?.length ?? 0) > 0)
    ) {
      panic(
        c,
        "inner receipt-dependent captures are unsupported in a smart batch; capture the outer command instead",
      );
    }

    // Once a command yields actions inside a batch, later chain-state reads
    // (non-batchable helpers, inline calls) become misleading — flag it.
    const trackBatchActions = (res: Action[] | void): Action[] | void => {
      if (batchContext && Array.isArray(res) && res.length > 0) {
        batchContext.hasActions = true;
        // A block passes on the very actions of its lines. What is carried is
        // called some other way.
        const { route } = batchContext;
        if (route && !options?.carried)
          for (const action of res)
            if (isTransactionAction(action) && !route.calls.includes(action))
              route.calls.push(action);
      }
      return res;
    };

    // Before its arguments are evaluated, and for good: also when the line
    // turns out to make no action, or is refused.
    if (
      batchContext &&
      !(
        target.kind === "module" &&
        target.module === input.std() &&
        target.localName === "set"
      )
    )
      batchContext.openingOver = true;

    // The box of the definition whose body this line is of.
    const around = options?.box as CommandBox | undefined;
    const shares = around?.command(
      target.kind === "module" && target.module === input.std()
        ? target.localName
        : undefined,
    );
    // One of a bundled module written in EVML: a definition, that a script
    // uses as any other command.
    const ofModule = target.kind === "module" && !!schema?.definition;
    const defines =
      ofModule || target.kind === "def" || target.module instanceof EvmlModule;
    const box = defines
      ? new CommandBox({
          name: c.module ? `${c.module}:${c.name}` : c.name,
          module: input.std(),
          entries: input.entries(),
          names: input.names(),
          realRun: input.realRun,
          simulation: simulated,
          modules: input.modules,
          home: ofModule ? target.module : undefined,
        })
      : shares
        ? around
        : undefined;

    // A line whose captures cannot work does not run at all — the same
    // rules the analyzer reports, for callers that bypass it.
    if (hasAnyCaptures(c)) {
      const [issue] = captureStructureIssues(c, {
        blockCommand:
          target.kind === "def" ||
          runsBlockInline(target.module.name, target.localName, c),
        context: smart ? "smart" : batchContext ? "collecting" : "execution",
        // Whether the line sends anything is only known once it has run,
        // so the interpreter judges that case itself.
        sendsNothing: false,
      });
      if (issue) panic(c, issue.message);
    }

    // The declarations the refusal captures resolve against: the command's
    // own plus those of every helper the line evaluates. Gathered before
    // the line runs so an ambiguous bare name is refused up front. Revert
    // captures never read them — a revert is decoded with the failing
    // action's ABI.
    let declared: DeclaredErrorEntry[] | undefined;
    if (refusal.length > 0 || revert.length > 0) {
      try {
        if (refusal.length > 0) {
          declared = await collectLineDeclaredErrors(c, lookup);
          checkCaptureNames(refusal, declared);
        }
        // A revert clause reads no declarations, but a malformed inline
        // signature is a script error whatever the source — reject it
        // before the line runs instead of once a transaction fails.
        if (revert.length > 0) checkCaptureNames(revert, []);
      } catch (err) {
        if (err instanceof NodeError) throw err;
        panic(c, (err as Error).message, err);
      }
    }

    /**
     * Refusal captures observe the line failing before any action exists —
     * the command refusing to run (a failed preflight, an invalid amount,
     * a missing argument), a helper in its arguments refusing with a
     * declared error, or an inline call that reverted while the arguments
     * were evaluated. That failure lands here: it is resolved against the
     * refusal clauses only and the command yields no actions. Ordinary
     * script errors (NodeError) stay uncapturable — an undeclared helper
     * failure among them; only a declared refusal is let through its
     * wrappers, and the wrapper itself is what propagates when no clause
     * matches. Revert clauses never see any of this: a line carrying only
     * `-!>` / `-?!>` propagates its pre-send failure untouched.
     */
    const captureCommandFailure = async (
      err: unknown,
      /** It was sent, and then did not end well: nothing is undone. */
      sent = false,
    ): Promise<boolean> => {
      // A refused composition leaves no calls, predicted addresses or
      // assignments behind. An actual dispatch cannot be rolled back.
      if (checkpoint && !sent) {
        if (input.dispatchCount() !== dispatchCount) return false;
        checkpoint.restoreBindings();
        restoreReservations();
        if (batchContext) batchContext.hasActions = checkpoint.hasActions;
        if (batchContext?.route)
          batchContext.route.calls.length = checkpoint.calls;
        if (smart) {
          smart.rollbackSnapshots(checkpoint.steps);
          smart.plan.steps.length = checkpoint.steps;
          smart.plan.captures.length = checkpoint.captures;
          if (checkpoint.crossChain === undefined) delete smart.plan.crossChain;
          else smart.plan.crossChain = checkpoint.crossChain;
          for (const { frame, ...flags } of loopCheckpoint)
            Object.assign(frame, flags);
        }
      }
      const refused = capturableDeclaredCause(err);
      if (refused) {
        if (observed.has(refused)) return false;
        observed.add(refused);
      } else if (err instanceof NodeError) {
        return false;
      }
      if (refusal.length === 0) return false;
      try {
        await resolveErrorCaptures(err, { declared }, refusal, input.bindings);
        // The line was handled before sending: its revert clauses have
        // nothing left to observe.
        setBoolVarsFalse(revert, input.bindings);
      } catch (resolveErr) {
        // No clause matched: the resolver rethrows the original failure by
        // identity, and the caller reports it the way an uncaptured
        // failure is reported (location prefix, original cause). Anything
        // else is a script error about the capture itself.
        if (resolveErr === err) return false;
        throw resolveErr;
      }
      return true;
    };

    // Provenance: the actions this command's block produces are carried by
    // the actions the command returns (unless it reports their outcome
    // itself through `carry`).
    const frame: ProvenanceFrame = { collected: [], carried: false };
    let res: Action[] | void;
    /** Runs a part of the command with a report of its own. */
    let reported:
      | ((run: (report: CommandReport) => Promise<unknown>) => Promise<unknown>)
      | undefined;
    const outputs: NonNullable<NodesInterpreters["outputs"]> = { values: [] };
    /** Names what the command gave. One that failed gave nothing, whatever
     *  the names had before. */
    const nameOutputs = (given: readonly Value[] | undefined) => {
      if (!c.outputCapture) return;
      if (given)
        return applyDestructure(
          c.outputCapture,
          given as Data[],
          c.name,
          input.bindings,
          (assignments) => {
            const state = batchContext?.smartState;
            const marked = new Set(c.outputLive?.map((name) => `$${name}`));
            const [first] = marked;
            if (first && !state)
              throw new ErrorException(
                `${first}! is live, so it exists only in a smart block: write \`!(\`, or ${first} for a value known now`,
              );
            const known = assignments.filter(([name]) => !marked.has(name));
            const unmarked = known.find(([, value]) => hasRuntimeValue(value));
            if (unmarked)
              throw new ErrorException(unmarkedLiveMessage(unmarked[0]));
            assignInScope(input.bindings, state, known, false);
            assignInScope(
              input.bindings,
              state,
              assignments.filter(([name]) => marked.has(name)),
              true,
            );
          },
        );
      const names: string[] = [];
      slotNames(c.outputCapture, names);
      for (const live of [false, true])
        assignInScope(
          input.bindings,
          batchContext?.smartState,
          names
            .filter((name) => !!c.outputLive?.includes(name) === live)
            .map((name) => [`$${name}`, null]),
          live,
        );
    };
    const carry = (
      inner: Action[],
      outcome: Promise<ActionOutcome>,
      id?: string,
    ) => {
      frame.carried = true;
      input.outcomes().carry(inner, outcome, id);
    };
    try {
      const commandInterpreters: NodesInterpreters = {
        ...withInheritedOptions(rawInterpreters, {
          ...options,
          box,
          provenance: frame,
        }),
        box,
        outputs,
        actionCallback,
        previewWallet: simulated ? input.previewWallet : undefined,
        dispatch: async (actions: Action[]) => {
          const results: unknown[] = [];
          // A captureless stand-in for the line: these sends are not what
          // its captures observe.
          await input.executeWithCaptures(
            { ...c, eventCaptures: [], errorCaptures: [], txCaptures: [] },
            actions,
            actionCallback,
            [],
            simulated,
            { results },
          );
          return results;
        },
      };
      if (target.kind === "def") {
        res = await target.def.run(input.std(), c, commandInterpreters);
      } else {
        // Modules dispatch on the node's name; renamed imports swap in the
        // module-local name.
        const localNode =
          target.localName === c.name ? c : { ...c, name: target.localName };
        const { module } = target;
        const entries = input.entries();
        reported = (run) =>
          entries.during(async (busy) => {
            const tasks = createCommandReport({
              entries,
              module,
              busy,
              simulation: simulated,
              names: input.names(),
              interpreters: commandInterpreters,
              realRun: input.realRun,
              of: input.placeOf(written),
              carry,
              box: defines ? undefined : box,
            });
            try {
              const given = await run(tasks.report);
              await tasks.end();
              return given;
            } catch (err) {
              await tasks.fail(err);
              throw err;
            }
          });
        res = (await reported((report) =>
          module.interpretCommand(localNode, {
            ...commandInterpreters,
            report,
          }),
        )) as Action[] | void;
      }
      if (defines) box?.close();
    } catch (err) {
      if (defines) box?.fail(err);
      if (err instanceof ControlFlowSignal) throw err;
      // A revert of a call that the command has sent.
      const failed = ofModule ? failedSend(err) : undefined;
      if (failed && revert.length > 0) {
        await input.executeWithCaptures(
          c,
          [],
          actionCallback,
          revert,
          simulated,
          { failed },
        );
        setBoolVarsFalse(refusal, input.bindings);
        nameOutputs(undefined);
        return trackBatchActions([]);
      }
      if (!failed && (await captureCommandFailure(err))) {
        nameOutputs(undefined);
        return trackBatchActions([]);
      }
      if (err instanceof NodeError) throw err;
      panic(c, (err as Error).message, err);
    }
    const produced = Array.isArray(res) ? res : [];
    if (frame.collected.length > 0 && !frame.carried)
      input.outcomes().link(frame.collected, produced);
    for (const action of produced) linkPlan(input.outcomes(), action);
    options?.provenance?.collected.push(...produced);
    try {
      // The line composed: a required refusal is an assertion failure
      // before anything is sent, an optional one reads `false`. One that
      // waits for its task can still be refused by how that ends.
      const notRefused = (over: boolean) => {
        if (refusal.length === 0) return;
        if (over && captureListRequiresFailure(refusal))
          throw new ErrorException(
            "expected the line to refuse, but it succeeded",
          );
        setBoolVarsFalse(refusal, input.bindings);
      };
      notRefused(!outputs.after);
      let reverted = false;
      const nothingSent = input.dispatchCount() === dispatchCount;
      const actions = await input.executeWithCaptures(
        c,
        res,
        actionCallback,
        revert,
        simulated,
        ofModule && actionCallback ? {} : undefined,
        (first) => {
          reverted = true;
          if (first && nothingSent) restoreReservations();
        },
      );
      const { after } = outputs;
      if (after) {
        try {
          if (!reverted) await reported!(after);
        } catch (err) {
          if (!(await captureCommandFailure(err, true))) throw err;
          nameOutputs(undefined);
          return trackBatchActions(actions);
        }
        notRefused(true);
      }
      nameOutputs(reverted ? undefined : outputs.values);
      if (
        actions &&
        !batchContext &&
        !options?.carried &&
        !simulated &&
        !actionCallback &&
        !input.realRun()
      ) {
        // Inline blocks return the very actions already seen on inner lines.
        for (const action of actions) {
          if (prepared.has(action)) continue;
          prepared.add(action);
          if (isTransactionAction(action))
            await notePreparedTransaction(input.std(), action);
          input.onPrepared(action);
        }
      }
      return trackBatchActions(actions);
    } catch (err) {
      if (err instanceof NodeError || err instanceof ControlFlowSignal)
        throw err;
      panic(c, (err as Error).message, err);
    }
  };
}

interface FailedSend {
  error: unknown;
  action: Action;
}

/** The action whose sending failed with an error. */
const failedSends = new WeakMap<object, Action>();

/** The failed sending that an error comes from. */
function failedSend(from: unknown): FailedSend | undefined {
  const seen = new Set<unknown>();
  for (let error = from; error && typeof error === "object"; ) {
    if (seen.has(error)) return;
    seen.add(error);
    const action = failedSends.get(error);
    if (action) return { error, action };
    error = (error as { cause?: unknown }).cause;
  }
}

function applyReturnLens(
  value: Value,
  slots: DestructureSlot[],
  n: CallExpressionNode,
): Value {
  try {
    // A named struct used to be a single object in viem's return slot.
    const outputs = Array.isArray(value) && tupleNames(value) ? [value] : value;
    return applyValueLens(outputs, slots) as Value;
  } catch (err) {
    panic(n, (err as Error).message, err);
  }
}

/** Whether any hop of a (possibly chained) call expression is a `::!`
 *  on-chain read hop. */
function chainHasBangHop(n: CallExpressionNode): boolean {
  let cur: Node = n;
  while (cur.type === NodeType.CallExpression) {
    if ((cur as CallExpressionNode).bang) return true;
    cur = (cur as CallExpressionNode).target as Node;
  }
  return false;
}

export function makeExecutionResolveCallExpression(
  input: Pick<ExecutionResolversInput, "bindings" | "getClient">,
): InterpretCtx["resolveCallExpression"] {
  return async (n, evaluate, options) => {
    // `::!` hops construct their call on-chain at assertion time — there
    // is nothing to eth_call at composition time.
    if (chainHasBangHop(n)) {
      if (!n.bang)
        panic(
          n,
          `${n.method}() would be read now, from an address known only when the transaction runs: write \`::!{${n.method}(argTypes)(returnTypes) args…}\``,
        );
      panic(
        n,
        "a live call (`::!`, or `$x!::`) evaluates on-chain and is only valid inside an on-chain expression",
      );
    }
    // Inline calls are read-only `eth_call`s: inside a batch they run at
    // batch-build time and cannot observe earlier batch actions. Reads
    // before the first action are still sound, so they stay allowed.
    const batchContext: BatchContext | undefined = options?.batchContext;
    if (batchContext?.hasActions) {
      panic(
        n,
        `inline call ${n.target.value ?? "<target>"}::${n.method}() reads on-chain state at batch-build time and cannot observe the effects of earlier actions in the same ${batchContext.name}; read it into a variable with \`set\` at the beginning of the ${batchContext.name} and use the variable instead`,
      );
    }

    const [target, ...args] = await evaluate([n.target, ...n.args]);
    if (
      !isTagged(target) ||
      target.kind !== "Address" ||
      !isAddress(target.value)
    )
      panic(n, `invalid target. Expected an address, but got ${target}`);
    const targetAddress = target.value;
    const client = await input.getClient();

    let abi: Abi;
    if (n.inputTypes && n.outputTypes) {
      const sig = `function ${n.method}${n.inputTypes} external view returns ${n.outputTypes}`;
      abi = [parseAbiItem(sig) as Abi[number]];
    } else {
      const chainId = client.chain?.id ?? (await client.getChainId());
      const targetAbi = input.bindings.getBindingValue(
        abiBindingKey(chainId, targetAddress),
        ABI,
      );
      if (!targetAbi) panic(n, `no ABI found for ${targetAddress}`);
      const named = targetAbi.filter(
        (item) => item.type === "function" && item.name === n.method,
      );
      const fits = (named as AbiFunction[]).filter(
        (item) => item.inputs.length === args.length,
      );
      if (fits.length !== 1) {
        const advice = `write its types: ::{${n.method}(argTypes)(returnTypes) args…}`;
        panic(
          n,
          fits.length
            ? `${targetAddress} has ${fits.length} functions ${n.method}() with ${args.length} arguments, so ${advice}`
            : named.length
              ? `${n.method}() of ${targetAddress} does not take ${args.length} arguments`
              : `${targetAddress} has no function ${n.method}() in its ABI. If it does exist, ${advice}`,
        );
      }
      abi = fits;
    }

    try {
      const fn = abi[0] as AbiFunction;
      const res = await client.readContract({
        abi,
        functionName: n.method,
        args: coerceAbiArgs(fn.inputs, args, `${fn.name} call`),
        address: targetAddress,
      });

      const typed = abiResult(fn.outputs, res);
      if (typed === undefined) return;
      const result = n.returnDestructure
        ? applyReturnLens(typed, n.returnDestructure, n)
        : typed;

      // Direct reads have always exposed a selected top-level bigint
      // as Num. Nested unsigned integers retain viem's host representation.
      if (result instanceof Num && typeof hostValue(result) === "bigint")
        return Num.fromBigInt(result.toBigInt());
      return result;
    } catch (err) {
      const err_ = err as Error;
      panic(
        n,
        `calling ${n.target.value ?? targetAddress} failed: ${err_.message}`,
        err,
      );
    }
  };
}

/**
 * The acting context a block scopes: the chain and the acting account.
 * A bare `switch` changes them until the end of the block it is written
 * in, so every block remembers them on entry and puts them back on exit.
 */
export interface BlockContextScope {
  /** What the block is entered with. */
  enter(): unknown;
  /** Put it back. Returns the action that moves the host back to the
   *  chain, when the chain was changed inside the block. */
  leave(entered: unknown): Action | undefined;
  /** Send that action through the run's ordinary send path. */
  dispatch(
    action: Action,
    actionCallback: ActionCallback,
    simulated: boolean,
  ): Promise<void>;
}

/** Block expression resolver — execution and DEF callers both share this. */
export function makeResolveBlockExpression(
  bindings: BindingsManager,
  scope?: BlockContextScope,
): InterpretCtx["resolveBlockExpression"] {
  return async (n, interpreters, options = {}) => {
    const context = scope;
    const bodyOptions = options;
    const callback = options.actionCallback;
    const simulated = options.simulation === true;
    bindings.enterScope();
    const entered = context?.enter();
    const results: any[] = [];
    try {
      if (options.blockInitializer) await options.blockInitializer();
      for (const node of n.body) {
        const r = await interpreters.interpretNode(node, bodyOptions);
        if (Array.isArray(r)) results.push(...r);
        else results.push(r);
      }
      // The block ends and the script goes on: the host follows the
      // interpreter back to the chain the block was entered on.
      const back = context?.leave(entered);
      if (back) {
        if (callback) await context!.dispatch(back, callback, simulated);
        results.push(back);
      }
      return results.filter((r) => !!r);
    } catch (err) {
      // Every exit puts the chain and the account back in the interpreter
      // (a second `leave` after a failed send above finds nothing to do).
      const back = context?.leave(entered);
      // A control-flow signal (`loop break`, `def return`, …) interrupts
      // the block mid-way. Prepend what this block already produced so the
      // construct that catches the signal can still return those actions
      // (in execution mode they were already streamed; in collection mode
      // this is the only copy).
      if (err instanceof ControlFlowSignal) {
        // After an `exit` nothing else runs, as after a failure: the host
        // is only moved back when the script goes on. A failure of that
        // send never replaces the signal.
        const goesOn = back && !(err instanceof ExitSignal);
        if (goesOn && callback)
          await context!.dispatch(back, callback, simulated).catch(() => {});
        err.actions = [
          ...results.filter((r) => !!r),
          ...err.actions,
          ...(goesOn ? [back] : []),
        ];
      }
      throw err;
    } finally {
      // finally, not fall-through: signals unwind through here and are
      // caught upstream, so the scope must exit even on throw or scopes
      // would go unbalanced.
      bindings.exitScope();
    }
  };
}

// ---------------------------------------------------------------------------
// Captures (execution-only — kept here so Interpreter stays slim)
// ---------------------------------------------------------------------------

export interface CapturesInput {
  bindings: BindingsManager;
  getClient: (chainId?: number) => Promise<PublicClient>;
  interpretNode: NodeInterpreter;
  /** Observes every action the first time it is dispatched to an
   *  `actionCallback` — including callbacks swapped in by inner scopes
   *  (`sim:fork` consumes its block's actions and returns none, so this
   *  is the only place a caller can see what a simulation executed). */
  onActionDispatch?: (action: Action) => void;
  /** Wraps every send: the interpreter's transaction box and outcome
   *  settlement. `simulated` is true for sends inside `sim:fork`. */
  aroundSend?: (
    action: Action,
    send: (report?: ActionReport) => Promise<unknown>,
    simulated: boolean,
  ) => Promise<unknown>;
}

export function makeExecuteWithCaptures(
  input: CapturesInput,
): ExecutionResolversInput["executeWithCaptures"] {
  const { bindings, getClient, interpretNode, onActionDispatch, aroundSend } =
    input;

  const captureChain = async (id?: number): Promise<number> =>
    id ?? (await getClient()).getChainId();

  /** The cached ABI of an action's target, when the action is a
   *  transaction to a known contract. */
  const tryLookupAbi = async (action: Action): Promise<Abi | undefined> => {
    if (isTransactionAction(action) && action.to) {
      try {
        const chainId = await captureChain(action.chainId);
        return bindings.getBindingValue(
          abiBindingKey(chainId, action.to),
          BindingsSpace.ABI,
        ) as Abi | undefined;
      } catch {
        return undefined;
      }
    }
    return undefined;
  };

  /** The ABI a contract's events are read with: the cached one, else
   *  fetched, and cached for the captures after it. Undefined when it is not
   *  published: the transaction is already sent, so the capture goes on with
   *  what else it knows. */
  const contractAbi = async (
    address: Address,
    chainId?: number,
  ): Promise<Abi | undefined> => {
    try {
      const key = abiBindingKey(await captureChain(chainId), address);
      const cached = bindings.getBindingValue(key, BindingsSpace.ABI);
      if (cached) return cached as Abi;
      const [, abi] = await fetchAbi(address, await getClient(chainId));
      bindings.setBinding(key, abi, BindingsSpace.ABI, false, undefined, true);
      return abi;
    } catch {
      return undefined;
    }
  };

  // Stamp the current chain id on any TransactionAction that doesn't
  // already carry one. Commands like `exec` build their actions via
  // `encodeAction` without knowing what chain they run on; the chain
  // is whatever the Interpreter's `#chainId` is at execution time. The
  // terminal executor uses `action.chainId` to pick the right chain
  // when sending a transaction (so the wallet can be on a different
  // chain than the one the script targets).
  //
  // Only stamp when an `actionCallback` is provided — i.e. the actions
  // are actually about to be executed against a wallet. Without a
  // callback, `interpret()` is being used for structural inspection
  // (tests, dry-runs, doc generation) where adding `chainId` would
  // bloat fixtures with no benefit.
  //
  // We let `getClient()` failures propagate: if the script `switch`ed to
  // a chain we don't know how to build a client for, surfacing the error
  // here is far more useful than letting the executor send the tx to
  // whatever chain the wallet happens to be on.
  const stampChainId = async (actions: Action[] | void): Promise<void> => {
    if (!actions || actions.length === 0) return;
    let chainId: number | undefined;
    for (const action of actions) {
      if (isTransactionAction(action) && action.chainId === undefined) {
        if (chainId === undefined) {
          chainId = await getClient().then((c) => c.getChainId());
        }
        action.chainId = chainId;
      }
    }
  };

  // Actions already sent through the callback. Block commands (`if`,
  // `loop`, def bodies) thread the callback into their block — where each
  // inner command's actions execute — and then return those same action
  // objects as their own result, which lands here a second time at the
  // outer command's boundary. Executing only unseen actions keeps the
  // bubbling (callers still receive the actions) without re-sending them.
  // Receipts are recorded per action so a capture at an outer boundary
  // (`if`/`loop`/def commands) can read them without re-executing.
  const executed = new WeakSet<Action>();
  const receiptByAction = new WeakMap<Action, unknown>();

  const executeOnce = async (
    action: Action,
    actionCallback: ActionCallback,
    simulated: boolean,
  ): Promise<unknown> => {
    if (executed.has(action)) return receiptByAction.get(action);
    executed.add(action);
    onActionDispatch?.(action);
    const send = (report?: ActionReport) => actionCallback(action, report);
    let receipt: unknown;
    try {
      receipt = await (aroundSend
        ? aroundSend(action, send, simulated)
        : send());
    } catch (error) {
      if (error && typeof error === "object") failedSends.set(error, action);
      throw error;
    }
    receiptByAction.set(action, receipt);
    return receipt;
  };

  // `revert` is the line's revert-capture family only (`-!>`, `-?!>`):
  // refusal captures were settled by the command resolver before the line
  // reached this point.
  return async (
    c,
    res,
    actionCallback,
    revert,
    simulated = false,
    sent,
    onRevert,
  ) => {
    const hasEventCaptures =
      c.eventCaptures != null && c.eventCaptures.length > 0;
    const hasErrorCaptures = revert.length > 0;
    const hasTxCaptures = c.txCaptures != null && c.txCaptures.length > 0;

    if (actionCallback) await stampChainId(res);

    if (!hasEventCaptures && !hasErrorCaptures && !hasTxCaptures) {
      if (res && actionCallback) {
        for (const action of res) {
          const result = await executeOnce(action, actionCallback, simulated);
          sent?.results?.push(result);
        }
      }
      return res;
    }

    // Structural rules (tx + error captures, captures on block commands,
    // duplicate tx captures, revert captures inside a block) were checked
    // before the command ran — see `captureStructureIssues` in the command
    // resolver.
    const requiresFailure =
      hasErrorCaptures && captureListRequiresFailure(revert);

    // A command that completed without producing actions sent nothing, so
    // there is no revert to observe: optional flags read `false`, a
    // required revert capture is an assertion failure.
    if (
      hasErrorCaptures &&
      !hasEventCaptures &&
      !hasTxCaptures &&
      !sent?.failed &&
      (!res || res.length === 0)
    ) {
      if (requiresFailure) {
        throw new ErrorException(
          "expected a revert, but the line sent no transaction",
        );
      }
      setBoolVarsFalse(revert, bindings);
      return res;
    }

    if (!actionCallback) {
      // No send context. A collecting block (safe:execute, batch, a
      // proposal) never gets here with revert captures — the structural
      // gate refuses them before the line runs — so this is a top-level
      // dry run (`interpret()` without a callback), where the actions are
      // returned instead of sent. Optional revert captures have nothing
      // to observe: clear their flags and let the actions through. Anything
      // that must observe the send itself — an event or tx capture, a
      // required revert capture — still needs an execution context.
      const onlyOptionalErrors =
        !hasEventCaptures && !hasTxCaptures && !requiresFailure;
      if (onlyOptionalErrors) {
        setBoolVarsFalse(revert, bindings);
        return res;
      }
      throw new ErrorException(
        "captures require an execution context with transaction access",
      );
    }

    if (!sent?.failed && (!res || res.length === 0)) {
      throw new ErrorException(
        "captures require a command that produces transaction actions",
      );
    }
    res ??= [];

    for (const action of res) {
      if (
        !isTransactionAction(action) &&
        !isBatchedAction(action) &&
        !("type" in action && action.type === "smartBatch")
      ) {
        throw new ErrorException(
          "captures require transaction actions (not RPC, wallet, or terminal actions)",
        );
      }
    }

    if (hasEventCaptures || hasTxCaptures) {
      // Actions bubbled out of `if`/`loop`/def bodies already executed at
      // an inner boundary — their recorded receipts are reused so every
      // transaction is sent exactly once.
      const receipts: any[] = [];
      for (const action of res) {
        receipts.push(await executeOnce(action, actionCallback, simulated));
      }

      if (hasEventCaptures) {
        const allLogs: (Log & { chainId?: number })[] = [];
        const targets = new Map<number | undefined, Action>();
        for (const [index, receipt] of receipts.entries()) {
          const action = res[index];
          const chainId = "chainId" in action ? action.chainId : undefined;
          if (!targets.has(chainId)) targets.set(chainId, action);
          if (Array.isArray(receipt?.logs))
            for (const log of receipt.logs) allLogs.push({ ...log, chainId });
        }
        await resolveEventCaptures(
          { logs: allLogs },
          async (chainId) => {
            const first = targets.get(chainId);
            return first && isTransactionAction(first) && first.to
              ? contractAbi(first.to, chainId)
              : undefined;
          },
          c.eventCaptures as EventCaptureNode[],
          bindings,
          interpretNode,
          contractAbi,
        );
      }

      if (hasTxCaptures) {
        const hashes = receipts
          .flatMap(
            (receipt) =>
              receiptHashes(receipt) ?? [
                (receipt as { transactionHash?: string } | undefined)
                  ?.transactionHash,
              ],
          )
          .filter((hash): hash is string => typeof hash === "string");
        if (!hashes.every(isTxHash))
          throw new ErrorException(
            "tx capture: invalid transaction hash in the receipt",
          );
        if (hashes.length === 0) {
          throw new ErrorException(
            "tx capture: the execution context returned no transaction receipts",
          );
        }
        for (const capture of c.txCaptures as TxCaptureNode[]) {
          // `$> $var` binds the last (primary) tx's hash; `$*> $var`
          // binds every hash as an array.
          bindings.assignAt(
            bindings.callDepth ?? 0,
            `$${capture.variable}`,
            capture.all ? hashes.map(bytes) : bytes(hashes[hashes.length - 1]),
            BindingsSpace.USER,
          );
        }
      }

      return [];
    }

    // Error captures
    // Error captures observe the send itself, so they can't apply to
    // actions that already executed inside an `if`/`loop`/def body — a
    // revert there would have propagated before reaching this boundary.
    // (The command of a module, written in EVML, says which of them failed.)
    for (const action of res) {
      if (executed.has(action) && !sent) {
        throw new ErrorException(
          "error captures are not supported on block commands (if/loop/def) — their transactions execute inside the block; capture on the inner commands instead",
        );
      }
    }

    // Send in order and stop at the first failure: that action's revert
    // is the line's failure. Whatever was sent before it stays sent — a
    // capture handles the failure, it does not roll the line back.
    let failure: FailedSend | undefined = sent?.failed;
    for (const action of res) {
      try {
        // Through `executeOnce`, so the send gets its transaction box and
        // settles its outcome; a revert still throws here for the capture.
        await executeOnce(action, actionCallback, simulated);
      } catch (error) {
        failure = { error, action };
        break;
      }
    }

    if (!failure) {
      if (requiresFailure) {
        throw new ErrorException(
          "expected transaction to revert but it succeeded",
        );
      }
      setBoolVarsFalse(revert, bindings);
      return [];
    }

    // Contract metadata belongs to the action that failed, not to the
    // first one a multi-action command produced. A revert is decoded with
    // that ABI (plus the builtins) only — never with the line's declared
    // errors.
    const abi = await tryLookupAbi(failure.action);
    await resolveErrorCaptures(failure.error, { abi }, revert, bindings);
    // A reverted first transaction created nothing. Drop this line's
    // predictions and let the next lookup read the actual account nonce.
    // Once an earlier transaction succeeded its creations must stay counted.
    onRevert?.(!sent?.failed && failure.action === res[0]);
    return [];
  };
}

// ---------------------------------------------------------------------------
// Prewarm / hover helper resolver
// ---------------------------------------------------------------------------

/** Inputs required to instantiate modules from the cache and dispatch a
 *  helper invocation against them. The interpreter's pre-resolved args
 *  arrive via the synthetic-node trick (see `syntheticHelperNode`). */
export interface PrewarmHelperInput {
  /** Cache of MODULE entries keyed by module name. */
  moduleCache: BindingsManager;
  /** Live USER bindings — passed straight through to instantiated modules. */
  bindings: BindingsManager;
  chainId: number;
  client: PublicClient | undefined;
  /** Pluggable module registry (loader by name). */
  registry: Map<string, () => Promise<{ default: IModuleConstructor }>>;
  /** Std constructor (special-cased to avoid going through the registry). */
  stdCtor: IModuleConstructor;
  /** Used to share an IPFS resolver across helper invocations. */
  buildModuleContext: (
    bindings: BindingsManager,
    chainId: number,
    client: PublicClient | undefined,
  ) => ModuleContext;
}

export function makePrewarmResolveHelper(
  input: PrewarmHelperInput,
): InterpretCtx["resolveHelper"] {
  return async (h, interpreters) => {
    // Same resolution order as execution: qualified module wins, then
    // import bindings recorded by the walk, then the std prelude.
    let ownerModuleName: string;
    let localName = h.name;

    if (h.module) {
      ownerModuleName = h.module;
    } else {
      const imported = input.bindings.getBindingValue(
        `@${h.name}`,
        BindingsSpace.IMPORT,
      ) as ImportValue | undefined;
      if (imported && imported.kind !== "command") {
        ownerModuleName = imported.module;
        localName = imported.name;
      } else {
        ownerModuleName = "std";
      }
    }

    const data = input.moduleCache.getBindingValue(
      ownerModuleName,
      BindingsSpace.MODULE,
    ) as ModuleData | undefined;

    if (!data?.helpers[localName]) {
      throw new ErrorException(
        `helper @${h.module ? `${h.module}:` : ""}${h.name} not found`,
      );
    }

    let Ctor: IModuleConstructor;
    if (ownerModuleName === "std") {
      Ctor = input.stdCtor;
    } else {
      const loader = input.registry.get(ownerModuleName);
      if (!loader) {
        throw new ErrorException(
          `module ${ownerModuleName} not found in registry`,
        );
      }
      const mod = await loader();
      Ctor = mod.default;
    }

    const ctx = input.buildModuleContext(
      input.bindings,
      input.chainId,
      input.client,
    );
    const instance = new Ctor(ctx);

    const localNode = localName === h.name ? h : { ...h, name: localName };
    const helper = await resolveHelperFn(instance.helpers[localName]);
    return helper(instance, localNode, interpreters);
  };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Throw the node-located error for `n`. `cause` is preserved when given:
 *  the message is for the user, but a caller that must tell WHY something
 *  failed (a chain revert vs a script mistake — see `isChainFailure`) can
 *  only do that from the original error. */
function panic(n: Node, msg: string, cause?: unknown): never {
  const error = ((): Error => {
    switch (n.type) {
      case CommandExpression:
        return new CommandError(n as CommandExpressionNode, msg);
      case HelperFunctionExpression:
        return new HelperFunctionError(n as HelperFunctionNode, msg);
      case Bareword:
        return new ExpressionError(n, msg, { name: "IdentifierError" });
      case VariableIdentifier:
        return new ExpressionError(n, msg, { name: "VariableIdentifierError" });
      default:
        return new ErrorException(msg);
    }
  })();
  if (cause !== undefined) error.cause = cause;
  throw error;
}

// Note: deliberately kept out of the public surface — `Address` is only
// imported to satisfy the type checker for the readContract call signature.
export type { Address };
