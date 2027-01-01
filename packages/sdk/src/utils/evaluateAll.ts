import type { Node, NodesInterpreters } from "../types";

/**
 * `Promise.all` over nodes of a script: all at once, unless one of them may
 * point the script at another chain (`switchesChain`) or is a definition with
 * a scope of its own, which the others would then be read in. Whatever
 * evaluates sibling nodes itself, instead of through `interpretNodes`, goes
 * through here.
 */
export function evaluateAll<N extends Node, T>(
  interpreters: NodesInterpreters,
  nodes: readonly N[],
  evaluate: (node: N) => Promise<T>,
): Promise<T[]> {
  return interpreters.evaluateAll
    ? interpreters.evaluateAll(nodes, evaluate)
    : Promise.all(nodes.map((node) => evaluate(node)));
}
