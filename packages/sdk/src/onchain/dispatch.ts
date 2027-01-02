/**
 * Cross-module dispatch for on-chain (`!`) helper faces.
 *
 * Any loaded module's helper may declare a `compile` face; inside an
 * on-chain expression the compiler hands the raw AST node to the owning
 * module's face through `compileOnchainHelper`. Resolution mirrors the
 * interpreter's execution-time helper resolution: qualified names are
 * strict, unqualified names go DEF bindings → IMPORT bindings → host module
 * → loaded modules → std.
 *
 * DEF comes first for the same reason it does off-chain: a `def @name!` in
 * the script should win over a module helper of the same name, so a script
 * can name its own lambda without checking what every loaded module already
 * exports.
 */
import { ErrorException, ExperimentalDisabledError } from "../errors";
import type { Module } from "../Module";
import type { DefValue, HelperFunctionNode, ImportValue, Node } from "../types";
import { BindingsSpace, NodeType, resolveHelper } from "../types";
import { buildArgsLengthErrorMsg } from "../utils/args";
import { computeCommandArity } from "../utils/arity";
import {
  experimentalDisabledMessage,
  isExperimentalEnabled,
} from "../utils/experimental";
import { partitionHelperArgs } from "../utils/namedArgs";
import type { ArgDef } from "../utils/schema";
import { compileDefCall, lookupOnchainDef } from "./defs";
import { checkedScalar } from "./live";
import { PRECOMPILED_OPERAND } from "./nodes";
import type { CompileCtx, HelperCompile, Scalar } from "./types";

/** The trailing `!` is the language convention for on-chain-evaluated
 *  helpers, so inside an on-chain expression any `!`-named helper is
 *  compiled (via its definition's `compile` face) rather than interpreted
 *  at composition time. */
export function isBangHelperNode(node: Node): node is HelperFunctionNode {
  return (
    node.type === NodeType.HelperFunctionExpression &&
    (node as HelperFunctionNode).name.endsWith("!")
  );
}

/**
 * The compiler's operand entry point, registered by `compile.ts` at module
 * load. A def is inlined by compiling its substituted body, but importing
 * `compile.ts` from here would close a cycle (compile → dispatch → compile),
 * so the dependency is inverted into this hook instead.
 */
type OperandCompiler = (ctx: CompileCtx, node: Node) => Promise<Scalar>;
let compileOperandRef: OperandCompiler | undefined;
let compileTypedRef: OperandCompiler | undefined;

export function setOperandCompiler(
  fn: OperandCompiler,
  typed: OperandCompiler,
): void {
  compileOperandRef = fn;
  compileTypedRef = typed;
}

/** Resolve what `node`'s name refers to, mirroring
 *  `makeExecutionResolveHelper`: qualified `@mod:name!` strict; unqualified
 *  → DEF bindings → IMPORT bindings (honoring renames) → host module →
 *  loaded-modules scan → std fallback. */
type Resolved =
  | { kind: "module"; owner: Module; localName: string }
  | { kind: "def"; def: DefValue };

function resolveOwner(ctx: CompileCtx, node: HelperFunctionNode): Resolved {
  const { modules } = ctx.module.context;
  const std = ctx.module.context.getStd?.();
  const name = node.name;

  const def = lookupOnchainDef(ctx, node);
  if (def) return { kind: "def", def };

  if (node.module) {
    const m =
      node.module === "std"
        ? std
        : node.module === ctx.module.name
          ? ctx.module
          : modules.find((mod) => mod.name === node.module);
    if (!m) {
      throw new ErrorException(`module ${node.module} not loaded`);
    }
    if (!m.helpers[name] && node.module === "std" && name === "num!") {
      throw new ErrorException(
        "@std:num! was removed: use @calc! with // or @calcFloor!/@calcCeil!",
      );
    }
    if (!m.helpers[name]) {
      throw new ErrorException(
        `unknown on-chain helper @${node.module}:${name}`,
      );
    }
    return { kind: "module", owner: m, localName: name };
  }

  const imported = ctx.module.bindingsManager.getBindingValue(
    `@${name}`,
    BindingsSpace.IMPORT,
  ) as ImportValue | undefined;
  if (imported) {
    const m =
      imported.module === "std"
        ? std
        : modules.find((mod) => mod.name === imported.module);
    if (!m) {
      throw new ErrorException(`module ${imported.module} not loaded`);
    }
    return { kind: "module", owner: m, localName: imported.name };
  }

  // The compiling module gets first pick of an unqualified name — EXCEPT
  // std, which stays the fallback it has always been. `assert` lives in
  // std, so every assertion compiles with std as `ctx.module`; letting
  // that win would shadow every loaded module's same-named face (the
  // signed `@superfluid:balance!` behind std's unsigned `@balance!`).
  if (ctx.module !== std && ctx.module.helpers[name]) {
    return { kind: "module", owner: ctx.module, localName: name };
  }
  // Never one defined in EVML, whose names are read qualified or imported.
  const scanned = modules.find(
    (mod) => mod.helpers[name] && !mod.onchainDefs.has(name),
  );
  if (scanned) {
    return { kind: "module", owner: scanned, localName: name };
  }
  if (std?.helpers[name]) {
    return { kind: "module", owner: std, localName: name };
  }
  if (name === "num!") {
    throw new ErrorException(
      "@num! was removed: use @calc! with // for checked integer division, or @calcFloor!/@calcCeil! for rounded quotients",
    );
  }
  throw new ErrorException(`unknown on-chain helper @${name}`);
}

/** The call with its arguments where its definition has them, whatever names
 *  it gives them: a face reads them by position. One that is left out before
 *  another that is given is undefined. */
function inOrder(
  node: HelperFunctionNode,
  defs: readonly ArgDef[],
  countsOwnArgs = false,
): HelperFunctionNode {
  const { positional, named, issues } = partitionHelperArgs(node.args, defs);
  if (issues.length > 0)
    throw new ErrorException(`@${node.name}: ${issues[0].message}`);
  const arity = computeCommandArity(defs, node.args);
  if (arity.isError && !countsOwnArgs)
    throw new ErrorException(
      defs.length
        ? `@${node.name}: ${buildArgsLengthErrorMsg(arity.effectiveArgCount, arity.comparison)}`
        : `@${node.name} takes no arguments`,
    );
  if (named.size === 0) return node;
  const rest = [...positional];
  const args = defs.flatMap((def) =>
    def.rest
      ? rest.splice(0)
      : [
          named.get(def.name)?.value ??
            (def.namedOnly ? undefined : rest.shift()),
        ],
  );
  while (args.length && args.at(-1) === undefined) args.pop();
  return { ...node, args: args as HelperFunctionNode["args"] };
}

/** A definition has no compile face of its own: it is INLINED. Its body is
 *  compiled with the call's argument nodes substituted for its parameters, so
 *  the result is indistinguishable from having written it at the call site. */
async function inlined(
  ctx: CompileCtx,
  def: DefValue,
  node: HelperFunctionNode,
): Promise<Scalar> {
  if (!compileOperandRef || !compileTypedRef) {
    throw new ErrorException(
      "the on-chain compiler is not initialised; this is a bug in the SDK wiring",
    );
  }
  return (await compileDefCall(
    ctx,
    def,
    node,
    compileOperandRef,
    compileTypedRef,
  )) as Scalar;
}

/**
 * Compile a `!` helper node into an operand by dispatching to the owning
 * module's `compile` face through its helper registry — the definition and
 * its compilation live in one file, and the owning module instance is
 * swapped into `ctx.module` so the face runs against its own module.
 */
export async function compileOnchainHelper(
  ctx: CompileCtx,
  node: HelperFunctionNode,
): Promise<Scalar> {
  const cached = (node as unknown as Record<string, unknown>)[
    PRECOMPILED_OPERAND
  ];
  if (cached !== undefined) return checkedScalar(ctx, cached as Scalar);
  const resolved = resolveOwner(ctx, node);
  if (resolved.kind === "def") return inlined(ctx, resolved.def, node);
  const { owner, localName } = resolved;
  const helper = await resolveHelper(owner.helpers[localName]);
  if (
    (helper as { experimental?: boolean }).experimental &&
    !isExperimentalEnabled()
  ) {
    throw new ExperimentalDisabledError(
      experimentalDisabledMessage("helper", localName),
    );
  }
  if (helper.definition)
    return inlined(ctx, helper.definition(owner), { ...node, name: localName });
  const compile = (helper as { compile?: HelperCompile }).compile;
  if (!compile) {
    throw new ErrorException(
      `@${node.name} does not support on-chain evaluation`,
    );
  }
  const { args, countsOwnArgs } = helper as {
    args?: readonly ArgDef[];
    countsOwnArgs?: boolean;
  };
  const bound = args ? inOrder(node, args, countsOwnArgs) : node;
  const localNode =
    localName === bound.name ? bound : { ...bound, name: localName };
  return checkedScalar(
    ctx,
    await compile(
      owner === ctx.module ? ctx : { ...ctx, module: owner },
      localNode,
    ),
  );
}
