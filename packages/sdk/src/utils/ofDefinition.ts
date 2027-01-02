import type {
  DefValue,
  ExecutionOrigin,
  Node,
  NodesInterpreters,
} from "../types";
import type { ArgDef, OptDef } from "./schema";

/**
 * The interpreters a module's definition runs with: what is written in it is
 * of `origin`, and what the script gives to it stays the script's. An explicit
 * per-call origin wins, as for the definitions a body calls.
 */
export function ofDefinition(
  def: DefValue,
  interpreters: NodesInterpreters,
  origin: ExecutionOrigin,
  /** What an error of the definition is said as. */
  failed: (error: unknown) => unknown = (error) => error,
): NodesInterpreters {
  const fields: (ArgDef | OptDef)[] = [...def.argDefs, ...(def.optDefs ?? [])];
  const ours = new Set<Node | undefined>([
    def.bodyNode,
    ...fields.flatMap((field) => [field.defaultNode, field.tokenNode]),
  ]);
  const inOrigin = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      throw failed(error);
    }
  };
  return {
    ...interpreters,
    origin,
    interpretNode: (n, options) =>
      ours.has(n)
        ? inOrigin(() => interpreters.interpretNode(n, { origin, ...options }))
        : interpreters.interpretNode(n, options),
    interpretNodes: (nodes, sequentally, options) =>
      nodes.some((n) => ours.has(n))
        ? inOrigin(() =>
            interpreters.interpretNodes(nodes, sequentally, {
              origin,
              ...options,
            }),
          )
        : interpreters.interpretNodes(nodes, sequentally, options),
  };
}
