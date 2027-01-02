import type {
  DefValue,
  HelperFunctionNode,
  Module,
  ModuleContext,
  Node,
} from "@evmcrispr/sdk";
import {
  BindingsManager,
  BindingsSpace,
  ErrorException,
  NodeType,
} from "@evmcrispr/sdk";
import { createOffchainOverlay, resolveHelper } from "@evmcrispr/sdk/host";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import { mapNodes } from "@evmcrispr/sdk/onchain/compiler";
import { collectHelpers } from "../astWalk";
import { plainName } from "../comments";
import {
  createInterpreter,
  makeExecutionResolveCallExpression,
  makeExecutionResolveHelper,
} from "./index";
import { qualified, readDefinition } from "./moduleFiles";
import { locateHelper } from "./resolution";

export interface TitleHelperInput {
  /** The std of the run. */
  std: Module;
  modules: readonly Module[];
  /** The bundled module that the definition is of, if it is of one. */
  home?: Module;
  /** What the parameters were given, by their plain names. */
  values: ReadonlyMap<string, unknown>;
}

const no = (what: string) => () => {
  throw new ErrorException(`the title of a box cannot ${what}`);
};

/** The nodes that a definition evaluates. */
const nodesOf = (def: DefValue): Node[] => [
  def.bodyNode,
  ...def.argDefs.flatMap(({ defaultNode }) =>
    defaultNode ? [defaultNode as Node] : [],
  ),
];

/**
 * What a helper of a title comes to, when `@orElse` is in it: in a title it
 * also stands in for a value that only the chain knows. That gives its second
 * branch, and a parameter that is known by itself gives that parameter.
 */
export function withKnown(
  written: Node,
  { std, modules, home, values }: TitleHelperInput,
): Node {
  const unknown = (node: Node) => {
    let found = false;
    mapNodes(node, (n) => {
      if (n.type === NodeType.VariableIdentifier) {
        const name = plainName(String(n.value)).slice(1);
        found ||= values.has(name) && isRuntimeValue(values.get(name));
      }
      return n;
    });
    return found;
  };
  // In a module of ours it means what it says, whatever the script defines.
  const node = home ? qualified(written, home, new Set()) : written;
  return mapNodes(node, (n) => {
    if (n.type !== NodeType.HelperFunctionExpression) return n;
    const helper = n as HelperFunctionNode;
    if (helper.name !== "orElse" || helper.args.length !== 2) return n;
    const target = locateHelper(helper, {
      bindings: std.bindingsManager,
      std: () => std,
      modules: () => [...modules],
    });
    if (target.kind !== "module" || target.module !== std) return n;
    const [first, second] = helper.args;
    if (unknown(first)) return second;
    return first.type === NodeType.VariableIdentifier ? first : n;
  });
}

/**
 * Evaluates a helper of the title of a box, apart from the script: with
 * bindings of its own, that hold the parameters and no variable, on the chain
 * the script is on now, and without its account. What it uses must be marked
 * `inTitles`, or be a definition made only of those.
 *
 * What the script means by each name is looked up before it returns, so the
 * script may go on while the rest is read.
 */
export function readTitleHelper(
  written: Node,
  { std, modules, home, values }: TitleHelperInput,
): Promise<unknown> {
  const { context } = std;
  const own = new BindingsManager();
  const reached = new Set<string>();
  const known = new Set<DefValue>();

  /** Notes what the helpers in `node` are. */
  const look = (node: Node): void => {
    const helpers: HelperFunctionNode[] = [];
    collectHelpers(node, helpers);
    for (const h of helpers) {
      if (h.name.endsWith("!"))
        throw new ErrorException(`write @${plainName(h.name)}, without its !`);
      if (h.module) {
        reached.add(`${h.module}:${h.name}`);
        continue;
      }
      const target = locateHelper(h, {
        bindings: std.bindingsManager,
        std: () => std,
        modules: () => [...modules],
      });
      if (target.kind === "missing") throw new ErrorException(target.message);
      if (target.kind === "def") {
        own.setBinding(`@${h.name}`, target.def, BindingsSpace.DEF, true);
        if (known.has(target.def)) continue;
        known.add(target.def);
        nodesOf(target.def).forEach(look);
      } else if (target.kind === "module") {
        const { name } = target.module;
        reached.add(`${name}:${target.localName}`);
        if (target.module !== std)
          own.setBinding(
            `@${h.name}`,
            { module: name, name: target.localName, kind: "helper" },
            BindingsSpace.IMPORT,
            true,
          );
      }
    }
  };

  const node = mapNodes(
    home ? qualified(written, home, new Set()) : written,
    (n) =>
      n.type === NodeType.VariableIdentifier
        ? { ...n, value: plainName(String(n.value)) }
        : n,
  );
  look(node);
  for (const [name, value] of values) {
    if (value === undefined || isRuntimeValue(value)) continue;
    own.setBinding(`$${name}`, value as any, BindingsSpace.USER, true);
  }

  // Of the chain of this moment: the script may switch while it is read.
  const [client, chainId, chain] = [
    context.getClient(),
    context.getChainId(),
    context.getChain(),
  ];
  for (const pending of [client, chainId, chain]) pending.catch(() => {});

  const loaded: Module[] = [];
  const apart: ModuleContext = {
    bindingsManager: own,
    nonces: {},
    offchain: createOffchainOverlay(),
    ipfsResolver: context.ipfsResolver,
    modules: loaded,
    signal: context.signal,
    getClient: () => client,
    getChainId: () => chainId,
    getChain: () => chain,
    getTransport: (id) => context.getTransport(id),
    switchChainId: no("change the chain"),
    getConnectedAccount: no("ask for the account"),
    getSender: no("ask for the account"),
    setClient: no("change the chain"),
    setConnectedAccount: no("change the account"),
    setSender: no("change the account"),
    output: () => {},
    getStd: () => ownStd,
    loadModule: (name) => context.loadModule(name),
    getAvailableModuleNames: () => context.getAvailableModuleNames(),
    parseEvml: no("read EVML"),
    readDefinition: (module, source) =>
      readDefinition(module, source, () => {}),
    getSource: () => undefined,
  };
  const ownStd = new (
    std.constructor as new (
      context: ModuleContext,
    ) => Module
  )(apart);

  const read = async () => {
    const checked = new Set<string>();
    for (const full of reached) {
      if (checked.has(full)) continue;
      checked.add(full);
      const at = full.indexOf(":");
      const [name, local] = [full.slice(0, at), full.slice(at + 1)];
      let module =
        name === "std" ? ownStd : loaded.find((one) => one.name === name);
      if (!module) {
        const { default: Constructor } = await context.loadModule(name);
        module = new Constructor(apart);
        loaded.push(module);
      }
      if (module.constants[local] !== undefined) continue;
      const entry = module.helpers[local];
      if (!entry) throw new ErrorException(`there is no @${full}`);
      const helper = await resolveHelper(entry);
      if (helper.definition) {
        const def = helper.definition(module);
        const face = (def.kind === "helper" && def.plain) || def;
        // What it uses is added to `reached`, and checked in turn.
        nodesOf(face).forEach(look);
      } else if (!helper.inTitles)
        throw new ErrorException(`@${full} cannot be used in a title`);
    }
    const input = {
      bindings: own,
      std: () => ownStd,
      modules: () => loaded,
    };
    return createInterpreter({
      bindings: own,
      chainId: await chainId,
      client: undefined,
      onError: "throw",
      runsAlone: () => true,
      resolveHelper: makeExecutionResolveHelper(input),
      resolveCallExpression: makeExecutionResolveCallExpression({
        bindings: own,
        getClient: () => client,
      }),
    }).interpretNode(node);
  };
  return read();
}
