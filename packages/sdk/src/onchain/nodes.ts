/** Copies of definition bodies, without the compiler that reads them. */
import type {
  DefValue,
  DestructurePatternNode,
  HelperFunctionNode,
  Node,
} from "../types";
import { NodeType } from "../types";
import type { Operand } from "./types";

/** Keys whose values may hold child nodes. Mirrors the shapes the compiler
 *  walks elsewhere; anything else is copied by reference. */
export const CHILD_KEYS = [
  "args",
  "elements",
  "value",
  "target",
  "body",
] as const;

/** A copy of `node` with `change` applied to every node of it, children first,
 *  so what `change` puts in is not looked into. Only what changed is copied. */
export function mapNodes(node: Node, change: (node: Node) => Node): Node {
  if (!node || typeof node !== "object") return node;

  // `def` inside a body opens a new binding scope for its own parameters.
  if (
    node.type === NodeType.CommandExpression &&
    (node as unknown as { name?: string }).name === "def"
  ) {
    return node;
  }

  const source = node as unknown as Record<string, unknown>;
  const copy: Record<string, unknown> = { ...source };
  let changed = false;
  for (const key of CHILD_KEYS) {
    const child = source[key];
    if (Array.isArray(child)) {
      const mapped = child.map((c) =>
        c && typeof c === "object" && "type" in c
          ? mapNodes(c as Node, change)
          : c,
      );
      if (mapped.some((c, i) => c !== child[i])) {
        copy[key] = mapped;
        changed = true;
      }
      continue;
    }
    if (child && typeof child === "object" && "type" in child) {
      const mapped = mapNodes(child as Node, change);
      if (mapped !== child) {
        copy[key] = mapped;
        changed = true;
      }
    }
  }
  return change(changed ? (copy as unknown as Node) : node);
}

/** The variables an expression reads, the settings of modules aside. */
export function variablesOf(node: Node): string[] {
  const found: string[] = [];
  const slots = (written: readonly unknown[]) => {
    for (const slot of written)
      if (Array.isArray(slot)) slots(slot);
      else if (typeof slot === "string") found.push(slot);
  };
  mapNodes(node, (n) => {
    if (n.type === NodeType.DestructurePattern)
      slots((n as DestructurePatternNode).slots);
    if (
      n.type === NodeType.VariableIdentifier &&
      !String(n.value).includes(":")
    )
      found.push(String(n.value));
    return n;
  });
  return found;
}

/** The body of a `def @x!` as `@x` evaluates it: what is live in it is known,
 *  and each `@y!` is `@y`. */
export const plainForm = (body: Node): Node =>
  mapNodes(body, (node) => {
    const { live, bang, name } = node as {
      live?: unknown;
      bang?: boolean;
      name?: string;
    };
    if (node.type === NodeType.HelperFunctionExpression && name?.endsWith("!"))
      return { ...node, name: name.slice(0, -1), wasOnchain: true } as Node;
    if (node.type === NodeType.CallExpression && bang)
      return { ...node, bang: false } as Node;
    return live ? ({ ...node, live: undefined } as Node) : node;
  });

/**
 * The definition as its module hands it out: the siblings its body calls are
 * named with the module, so they are found wherever the body is inlined and a
 * definition of the caller cannot take their place. The arguments of a call
 * are the caller's own nodes, put in afterwards, and keep the caller's names.
 */
export function definitionOfModule(
  def: DefValue,
  module: string,
  siblings: ReadonlySet<string>,
): DefValue {
  const own = new Set(def.argDefs.map((p) => p.name));
  const named = (from: Node, hidden?: ReadonlySet<string>) =>
    mapNodes(from, (node) => {
      if (node.type !== NodeType.HelperFunctionExpression) return node;
      const call = node as HelperFunctionNode;
      return call.module || hidden?.has(call.name) || !siblings.has(call.name)
        ? node
        : ({ ...call, module } as Node);
    });
  return {
    ...def,
    argDefs: def.argDefs.map((p) =>
      p.defaultNode ? { ...p, defaultNode: named(p.defaultNode) } : p,
    ),
    bodyNode: named(def.bodyNode, own),
    module,
  };
}

/** Property carrying a pre-compiled operand on a synthetic node: the
 *  fold-lambda machinery substitutes the element placeholder this way
 *  (see `onchain/lambda.ts`). `compileOperand` short-circuits on it
 *  before any node-type dispatch. */
export const PRECOMPILED_OPERAND = "__evmcrisprOperand";

/** A synthetic bareword node that compiles to a fixed operand. */
export function operandNode(operand: Operand): Node {
  return {
    type: NodeType.Bareword,
    value: "element",
    [PRECOMPILED_OPERAND]: operand,
  } as unknown as Node;
}
