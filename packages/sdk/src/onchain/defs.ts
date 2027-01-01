/**
 * User-defined on-chain helpers: `def @name! [x!: number] number …`.
 *
 * A def's body is stored as an un-evaluated AST. Off-chain, `def` runs it by
 * pushing a scope, binding each `$param` to the argument's VALUE, and
 * interpreting. That cannot work here: an on-chain argument has no value at
 * build time — it is an operand, and often the fold element's marker word.
 *
 * So the compile path SUBSTITUTES instead. It copies the body and replaces
 * every `$param` identifier with the caller's argument NODE, then compiles
 * the result. The substituted node may itself be a precompiled operand (see
 * `operandNode`), which is exactly how a face hands the element in: the
 * marker lands wherever the body names its parameter, and a body naming it
 * twice produces two substitution windows for free.
 */
import { ErrorException } from "../errors";
import type { DefValue, HelperFunctionNode, ImportValue, Node } from "../types";
import { BindingsSpace, NodeType } from "../types";
import { partitionHelperArgs } from "../utils/namedArgs";
import type { ArgDef } from "../utils/schema";
import { argumentAs, definitionType, operandAs } from "./def-types";
import { CHILD_KEYS, mapNodes, variablesOf } from "./nodes";
import { isLiveArg } from "./reads";
import { isRuntimeValue } from "./smart-types";
import type { CompileCtx, Scalar } from "./types";

/**
 * A copy of `node` with each `$name` identifier replaced by its bound node.
 *
 * Shadowing: a nested `def` that rebinds one of these names owns it from
 * there down, so descending into its body would rewrite the wrong `$x`.
 * Nested defs are not substituted into at all — the inner def is compiled
 * later, through its own call, with its own bindings.
 */
function substitute(node: Node, bound: ReadonlyMap<string, Node>): Node {
  return mapNodes(node, (n) =>
    n.type === NodeType.VariableIdentifier
      ? (bound.get((n as { value: string }).value) ?? n)
      : n,
  );
}

/** Bind the call's arguments to the def's parameters by name, the same way
 *  `def`'s own runner does — named args fill by name, the rest positionally. */
function bindArgs(
  ctx: CompileCtx,
  name: string,
  argDefs: readonly ArgDef[],
  node: HelperFunctionNode,
): Map<string, Node> {
  const { positional, named, issues } = partitionHelperArgs(
    node.args,
    argDefs as ArgDef[],
  );
  if (issues.length > 0) {
    throw new ErrorException(`@${name}: ${issues[0].message}`);
  }

  const countDefs = argDefs.filter((p) => !named.has(p.name));
  const required = countDefs.filter((p) => !p.optional && !p.rest).length;
  const total = countDefs.filter((p) => !p.rest).length;
  if (countDefs.some((p) => p.rest)) {
    throw new ErrorException(
      `@${name} has a rest parameter, which an on-chain definition cannot take — the calldata layout is fixed when the assertion is built, so the number of arguments has to be known then`,
    );
  }
  if (positional.length < required || positional.length > total) {
    const expected =
      required === total ? `${required}` : `${required}-${total}`;
    throw new ErrorException(
      `@${name} expects ${expected} argument(s), got ${positional.length}`,
    );
  }

  const bound = new Map<string, Node>();
  let cursor = 0;
  for (const def of argDefs) {
    const argNode = named.get(def.name)?.value ?? positional[cursor++];
    if (argNode) {
      const marked = (argNode as { live?: boolean }).live;
      if (marked || isLiveArg(ctx, argNode)) requireLiveParameters(name, [def]);
      bound.set(`$${def.name}`, argNode);
    } else if (!def.optional && !def.defaultNode) {
      throw new ErrorException(`@${name} is missing argument $${def.name}`);
    }
  }
  return bound;
}

/** `$x!` accepts a live value and `$x` only a known one, in `def @name!` as in
 *  any other definition. */
export function requireLiveParameters(
  name: string,
  params: readonly ArgDef[],
): void {
  const known = params.find((p) => !p.live);
  if (known)
    throw new ErrorException(
      `@${name} gets a live value as $${known.name}: declare it as $${known.name}!, and write $${known.name}! in its body`,
    );
}

/** The on-chain definition a call names, if it names one: `@mod:name!` of the
 *  module, `@name!` of the script or of a `load` import list. A def is keyed
 *  with its `!` intact, so the node's own name is the key. */
export function lookupOnchainDef(
  ctx: CompileCtx,
  node: Pick<HelperFunctionNode, "module" | "name">,
): DefValue | undefined {
  const inModule = (module: string, name: string) =>
    ctx.module.context.modules
      .find((m) => m.name === module)
      ?.onchainDefs.get(name);
  if (node.module) return inModule(node.module, node.name);

  const bindings = ctx.module.bindingsManager;
  const own = bindings.getBindingValue(`@${node.name}`, BindingsSpace.DEF) as
    | DefValue
    | undefined;
  if (own?.kind === "helper") return own;
  const imported = bindings.getBindingValue(
    `@${node.name}`,
    BindingsSpace.IMPORT,
  ) as ImportValue | undefined;
  return imported && inModule(imported.module, imported.name);
}

/** A module defined in EVML has no settings and reads nobody else's. */
function refuseSettings(def: DefValue): void {
  const refuse = (node: Node) => {
    const name = (node as { value?: unknown }).value;
    if (
      node.type === NodeType.VariableIdentifier &&
      typeof name === "string" &&
      name.includes(":")
    )
      throw new ErrorException(
        `${name} cannot be read from module "${def.module}" — config variables are only accessible to their own module and the user script`,
      );
    return node;
  };
  mapNodes(def.bodyNode, refuse);
  for (const { defaultNode } of def.argDefs)
    if (defaultNode) mapNodes(defaultNode, refuse);
}

/**
 * Whether `name`'s definition can reach itself through other definitions.
 *
 * This is a question about DEFINITIONS, not about a particular expansion,
 * and that distinction is the whole point. Tracking names down the
 * expansion instead reports a false cycle for `@dbl!(@dbl!($x))`: two
 * sibling applications, each terminating, but the inner one is compiled
 * while the outer one is still on the stack. Reachability over the stored
 * bodies has no such confusion — `@quad!` mentions `@dbl!`, `@dbl!`
 * mentions nobody, so nothing recurses.
 *
 * Resolved at CALL time rather than at `def` time, because mutual recursion
 * is only visible once both halves exist.
 */
function findCycle(
  ctx: CompileCtx,
  name: string,
  def: DefValue,
): string[] | undefined {
  // By definition and not by name: two modules may use the same one.
  const seen = new Set<DefValue>();
  const walk = (body: Node, path: string[]): string[] | undefined => {
    for (const called of bangCallsIn(body)) {
      const target = lookupOnchainDef(ctx, called);
      if (!target) continue;
      const next = [...path, called.name];
      if (target === def) return next;
      if (seen.has(target)) continue;
      seen.add(target);
      const found = walk(target.bodyNode, next);
      if (found) return found;
    }
    return undefined;
  };
  return walk(def.bodyNode, [name]);
}

/** Every `!` helper called anywhere in a body. */
function bangCallsIn(node: Node): HelperFunctionNode[] {
  const out: HelperFunctionNode[] = [];
  const visit = (n: unknown): void => {
    if (!n || typeof n !== "object") return;
    const rec = n as Record<string, unknown>;
    if (
      rec.type === NodeType.HelperFunctionExpression &&
      typeof rec.name === "string" &&
      rec.name.endsWith("!")
    ) {
      out.push(n as HelperFunctionNode);
    }
    for (const key of CHILD_KEYS) {
      const child = rec[key];
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(node);
  return out;
}

/**
 * Compile a call to a user-defined on-chain helper by inlining it.
 *
 * `compileBody` is the compiler's own operand entry point, passed in to keep
 * this module free of a cycle back into `compile.ts`.
 */
export async function compileDefCall(
  ctx: CompileCtx,
  def: DefValue,
  node: HelperFunctionNode,
  compileBody: (ctx: CompileCtx, node: Node) => Promise<unknown>,
  /** As `compileBody`, with the type of the value. */
  compileTyped: (ctx: CompileCtx, node: Node) => Promise<unknown>,
): Promise<unknown> {
  const name = node.name;

  if (def.module) refuseSettings(def);
  const cycle = findCycle(ctx, name, def);
  if (cycle) {
    throw new ErrorException(
      `@${name} is defined in terms of itself (${cycle
        .map((n) => `@${n}`)
        .join(
          " → ",
        )}) — an on-chain definition is inlined where it is used, so it cannot recurse`,
    );
  }

  const bound = bindArgs(ctx, name, def.argDefs ?? [], node);
  for (const declared of def.argDefs ?? []) {
    const { name: param } = declared;
    const key = `$${param}`;
    let given = bound.get(key);
    // Defaults are known at the call. Inline their value, since inlining the
    // expression would let the caller's parameters shadow script variables.
    const fallback = declared.defaultNode;
    if (!given && fallback) {
      const value = await ctx.module.bindingsManager.asInScript(
        variablesOf(fallback),
        () => ctx.interpreters.interpretNode(fallback),
      );
      given = { type: NodeType.StringLiteral, value };
      bound.set(key, given);
    }
    if (!given) continue;
    const type = definitionType(declared, isLiveArg(ctx, given));
    if (type)
      bound.set(
        key,
        await argumentAs(ctx, `<${param}>`, type, given, compileTyped),
      );
  }
  const result = (await compileBody(
    ctx,
    substitute(def.bodyNode, bound),
  )) as Scalar;
  const type = definitionType(
    { type: def.returnType, abiType: def.returnAbiType },
    isRuntimeValue(result),
  );
  return type ? operandAs(ctx, `the result of @${name}`, type, result) : result;
}
