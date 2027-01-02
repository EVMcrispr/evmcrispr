import { definitionFrom } from "@evmcrispr/module-std";
import type {
  AST,
  CommandExpressionNode,
  DefValue,
  HelperFunctionNode,
  Module,
  Node,
} from "@evmcrispr/sdk";
import { ErrorException, NodeType } from "@evmcrispr/sdk";
import { parseScript } from "../parsers/script";

/** `value`, a node or what is in one, with each name in it said with the
 *  module it is of: what the script defines or imports with the same name
 *  does not take its place. The names of `hidden` are parameters. */
export function qualified(
  value: any,
  module: Module,
  hidden: Set<string>,
): any {
  if (Array.isArray(value))
    return value.map((item) => qualified(item, module, hidden));
  if (!value || typeof value !== "object") return value;
  const copy = Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === "loc" ? inner : qualified(inner, module, hidden),
    ]),
  );
  if (copy.module) return copy;
  if (copy.type === NodeType.CommandExpression)
    copy.module = module.commands[copy.name] ? module.name : "std";
  if (copy.type === NodeType.HelperFunctionExpression && !hidden.has(copy.name))
    copy.module =
      module.helpers[copy.name] || module.constants[copy.name]
        ? module.name
        : "std";
  return copy;
}

interface Read {
  def: DefValue;
  ast: AST;
}

/** What was read of each module, by its text: a file says the same in every
 *  run, and a definition keeps nothing of the one it is called in. */
const kept = new WeakMap<object, Map<string, Read>>();

/** The definition in a file of a module. `keep` is told of its nodes, to know
 *  what they were read from. */
export function readDefinition(
  module: Module,
  source: string,
  keep: (ast: AST) => void,
): DefValue {
  let files = kept.get(module.constructor);
  if (!files) {
    files = new Map();
    kept.set(module.constructor, files);
  }
  let read = files.get(source);
  if (!read) {
    read = readFile(module, source);
    files.set(source, read);
  }
  keep(read.ast);
  return read.def;
}

/** Codegen checked the file, so it holds a `def module` with one definition for
 *  each face of its name. */
function readFile(module: Module, source: string): Read {
  const { ast, errors } = parseScript(source);
  if (errors.length) throw new ErrorException(errors.join("\n"));
  const block = (ast.body[0] as CommandExpressionNode).args.at(-1) as Node & {
    body: CommandExpressionNode[];
  };
  const body = block.body.map((def): CommandExpressionNode => {
    const [name, signature, value] = def.args;
    const params = (signature as { params?: { name: string }[] }).params ?? [];
    const hidden = new Set(params.map((param) => param.name));
    return {
      ...def,
      args: [
        name,
        qualified(signature, module, new Set()),
        qualified(value, module, hidden),
      ],
    };
  });
  const defs = body.map((def) => ({
    live: (def.args[0] as HelperFunctionNode).name?.endsWith("!"),
    def: definitionFrom(module, def).defValue,
  }));
  const [first] = defs;
  const live = defs.find((d) => d.live)?.def ?? first.def;
  const known = defs.find((d) => !d.live)?.def;
  // Both faces written out: `@x` is its own, not the one `@x!` gives.
  const def =
    live.kind === "helper" && known?.kind === "helper" && known !== live
      ? { ...live, plain: known }
      : live;
  return { def, ast: { ...ast, body } as AST };
}
