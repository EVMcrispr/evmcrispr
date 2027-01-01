import type {
  ArgDef,
  BlockExpressionNode,
  CommandExpressionNode,
  DefHelperValue,
  DefValue,
  HelperFunctionNode,
  Module,
  Node,
  NodesInterpreters,
  OptDef,
  Value,
} from "@evmcrispr/sdk";
import {
  BindingsSpace,
  checkOpts,
  checkOutputs,
  conformToAbi,
  ErrorException,
  NodeType,
  partitionHelperArgs,
  validateArgType,
} from "@evmcrispr/sdk";
import {
  isRuntimeValue,
  smartValueAs,
  snapshotSmartValue,
} from "@evmcrispr/sdk/onchain";
import {
  defaultCompileCtx,
  interpretSmartValue,
  variablesOf,
  withSmartCompileContext,
} from "@evmcrispr/sdk/onchain/compiler";

const { USER, DEF } = BindingsSpace;

/** Whether a parameter is only read by the first line of a command, once: then
 *  nothing runs between the call and that reading, and its value needs no
 *  place of its own on-chain. */
function readAtOnce(body: Node, name: string): boolean {
  const reads = (value: unknown): number =>
    !value || typeof value !== "object"
      ? 0
      : ((value as Node).type === NodeType.VariableIdentifier &&
        (value as Node).value === `$${name}`
          ? 1
          : 0) + Object.values(value).reduce((n, v) => n + reads(v), 0);
  const lines = (body as BlockExpressionNode).body;
  const [first] = lines;
  return (
    reads(lines) === 1 &&
    reads(first) === 1 &&
    first.name !== "def" &&
    !first.args.some((arg) => arg.type === NodeType.BlockExpression)
  );
}

/** What errors call a parameter or an option. */
const labelOf = (def: ArgDef | OptDef, options: readonly OptDef[]): string =>
  options.includes(def as OptDef) ? `--${def.name}` : `<${def.name}>`;

export function definitionValue(
  module: Module,
  strict: boolean,
  { name, type, abiType }: Pick<ArgDef, "name" | "type" | "abiType">,
  value: unknown,
) {
  if (abiType)
    return conformToAbi(name, abiType, value, (type, live) =>
      smartValueAs(module, type, live),
    );
  if (strict && type !== "any" && !isRuntimeValue(value))
    validateArgType(name, value, type, module.types);
  return value;
}

function helperProxy(helper: HelperFunctionNode): DefHelperValue {
  return {
    kind: "helper",
    argDefs: [],
    bodyNode: helper,
    run: async (_, call, interpreters) => {
      const proxy: HelperFunctionNode = {
        ...helper,
        args: [...call.args, ...helper.args],
      };
      return interpreters.interpretNode(proxy);
    },
  };
}

/** Bind in the scope that the caller keeps open through body execution. */
export async function bindDefinitionArgs(
  module: Module,
  interpreters: NodesInterpreters,
  callNode: HelperFunctionNode | CommandExpressionNode,
  definition: Omit<DefValue, "run">,
  name: string,
  strict: boolean,
) {
  const { argDefs: paramDefs, optDefs = [], bodyNode } = definition;
  const isHelper = definition.kind === "helper";
  const { interpretNode } = interpreters;
  const interpretArgument = async (node: Node, def: ArgDef | OptDef) => {
    const label = { ...def, name: labelOf(def, optDefs) };
    if (isHelper || !interpreters.batchContext?.smartState)
      return definitionValue(module, strict, label, await interpretNode(node));
    // Read once, where the call is, as `set` does: whatever the body
    // changes, its parameter stays the value it was given.
    const ctx = defaultCompileCtx(module, interpreters);
    const value = await interpretSmartValue(ctx, node);
    return withSmartCompileContext(module, ctx, async () => {
      const checked = definitionValue(module, strict, label, value);
      return readAtOnce(bodyNode, def.name)
        ? checked
        : snapshotSmartValue(module, checked);
    });
  };
  if (!isHelper && "returnCapture" in callNode && callNode.returnCapture)
    throw new ErrorException(
      "capture the declared protocol call inside the user-defined command body",
    );

  if ("opts" in callNode) checkOutputs(callNode, name);

  if ("opts" in callNode)
    checkOpts(
      callNode,
      optDefs.map((o) => o.name),
    );

  // Named args (`name:value`) fill their param by name; positional args
  // fill the rest in order. Commands never receive NamedArg nodes, so
  // for them this partition is the identity.
  const { positional, named, issues } = partitionHelperArgs(
    callNode.args,
    paramDefs,
  );
  if (issues.length > 0) {
    throw new ErrorException(`${name}: ${issues[0].message}`);
  }

  const countDefs = paramDefs.filter((p) => !named.has(p.name));
  const requiredCount = countDefs.filter((p) => !p.optional && !p.rest).length;
  const hasRest = countDefs.some((p) => p.rest);
  const count = positional.length;
  if (count < requiredCount || (!hasRest && count > countDefs.length)) {
    const expected = hasRest
      ? `at least ${requiredCount}`
      : requiredCount === countDefs.length
        ? String(requiredCount)
        : `${requiredCount}-${countDefs.length}`;
    throw new ErrorException(
      `${name} expects ${expected} argument(s), got ${count}`,
    );
  }

  let cursor = 0;
  const nodeFor = (def: ArgDef): Node | undefined =>
    named.get(def.name)?.value ?? positional[cursor++];

  // All are evaluated where the caller is, and then bound. In a signature
  // between quotes each is seen by the next, until the next version.
  const bound: (() => void)[] = [];
  /** Those that have a value, for the box of the command. */
  const given = new Map<string, unknown>();
  const bind = (
    name: string,
    value: unknown,
    space: typeof USER | typeof DEF,
  ) => {
    const set = () =>
      module.bindingsManager.setBinding(
        name,
        value as Value | DefHelperValue,
        space,
        false,
        undefined,
        true,
      );
    if (strict) bound.push(set);
    else set();
  };

  const bindValue = (def: ArgDef | OptDef, value: unknown) => {
    given.set(def.name, value);
    bind(`$${def.name}`, value, USER);
  };
  const bindArgument = async (def: ArgDef | OptDef, node?: Node) => {
    if (node) return bindValue(def, await interpretArgument(node, def));
    const fallback = def.defaultNode;
    if (!fallback) return;
    const value = await module.bindingsManager.asInScript(
      variablesOf(fallback),
      () => interpretArgument(fallback, def),
    );
    bindValue(def, value);
  };

  for (const def of paramDefs) {
    // `to who: address`: a word of the call, and no name of the body.
    if (def.type === "keyword") {
      const node = nodeFor(def);
      if (node?.type !== NodeType.Bareword || node.value !== def.name)
        throw new ErrorException(
          `expected the word "${def.name}"${node?.value === undefined ? "" : `, got "${node.value}"`}`,
        );
      continue;
    }

    if (def.type === "helper") {
      const argNode = nodeFor(def);
      if (!argNode || argNode.type !== NodeType.HelperFunctionExpression) {
        throw new ErrorException(
          `@${def.name} must be a helper reference like @helperName`,
        );
      }
      bind(`@${def.name}`, helperProxy(argNode as HelperFunctionNode), DEF);
      continue;
    }
    if (def.rest) {
      const values = [];
      while (cursor < positional.length)
        values.push(await interpretArgument(positional[cursor++], def));
      bindValue(def, values);
    } else {
      await bindArgument(def, nodeFor(def));
    }
  }

  if (!isHelper && "opts" in callNode) {
    for (const def of optDefs)
      await bindArgument(
        def,
        callNode.opts.find((o) => o.name === def.name)?.value,
      );
  }
  for (const set of bound) set();
  return given;
}
