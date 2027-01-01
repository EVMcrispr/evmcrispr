import { Module } from "./Module";
import { definitionOfModule } from "./onchain/nodes";
import type {
  Commands,
  DefValue,
  ExecutionOrigin,
  HelperArgDefEntry,
  HelperFunctions,
  ICommand,
  ModuleContext,
  NodesInterpreters,
} from "./types";
import { BindingsSpace } from "./types";
import type { ArgType } from "./utils/schema";

/**
 * A module defined in EVML itself — either inline via the `module` command
 * or fetched by `load <alias> --from ipfs://...`. Built from the `def`
 * values collected out of the module block.
 *
 * `name` is the local alias the importer chose; `canonicalName` is the name
 * declared in the `module <name> (...)` block, kept for diagnostics and as
 * the execution origin of the module's def bodies.
 *
 * Def keys follow the DEF-space convention: bare `name` for commands,
 * `@name` for helpers.
 */
export class EvmlModule extends Module {
  readonly canonicalName: string;
  override readonly onchainDefs: ReadonlyMap<string, DefValue>;

  constructor(
    alias: string,
    canonicalName: string,
    defs: Map<string, DefValue>,
    context: ModuleContext,
    /** Where it was loaded from, when that is a file of its own. */
    source?: string,
  ) {
    const origin: ExecutionOrigin = {
      kind: "module",
      module: canonicalName,
      ...(source ? { source } : {}),
    };

    const siblings = new Set(
      [...defs.keys()].filter((k) => k.startsWith("@")).map((k) => k.slice(1)),
    );
    const onchainDefs = new Map<string, DefValue>();
    for (const [key, def] of defs) {
      if (def.kind !== "helper" || !key.endsWith("!")) continue;
      onchainDefs.set(key.slice(1), definitionOfModule(def, alias, siblings));
    }

    /** Run a def with the module's sibling defs bound scope-locally (so
     *  unqualified sibling names resolve, shadowing the caller's) and the
     *  module execution origin propagated into every nested interpretation. */
    // `@x` from `@x!`, for those that have no `def @x`.
    const offered = new Map(defs);
    for (const [key, def] of defs)
      if (def.kind === "helper" && def.plain && !defs.has(key.slice(0, -1)))
        offered.set(key.slice(0, -1), def.plain);

    const wrapRun =
      (def: DefValue) =>
      async (
        module: Module,
        node: any,
        interpreters: NodesInterpreters,
      ): Promise<any> => {
        const bm = module.bindingsManager;
        bm.enterScope("module");
        try {
          const std = context.getStd?.();
          for (const [key, sibling] of offered) {
            // Its own come before what the script defines or imports, but a
            // plain form after a helper of std.
            const name = key.slice(1);
            if (!defs.has(key) && (std?.helpers[name] || std?.constants[name]))
              continue;
            bm.setBinding(
              key,
              (key.startsWith("@") && onchainDefs.get(key.slice(1))) || sibling,
              BindingsSpace.DEF,
              false,
              undefined,
              true,
            );
          }
          return await def.run(module, node, withOrigin(interpreters, origin));
        } finally {
          bm.exitScope();
        }
      };

    const commands: Commands<any> = Object.create(null);
    const helpers: HelperFunctions<any> = Object.create(null);
    const helperReturnTypes: Record<string, ArgType> = Object.create(null);
    const helperHasArgs: Record<string, boolean> = Object.create(null);
    const helperArgDefs: Record<string, HelperArgDefEntry[]> =
      Object.create(null);

    for (const [key, def] of offered) {
      if (def.kind === "command") {
        const command: ICommand = {
          run: wrapRun(def),
          argDefs: def.argDefs,
          optDefs: def.optDefs ?? [],
        };
        commands[key] = command;
      } else {
        const run = wrapRun(def);
        const helperName = key.slice(1); // strip leading @
        // NOTE: resolveHelper distinguishes lazy loaders from helper fns by
        // arity — this wrapper must declare all three parameters.
        helpers[helperName] = (module, node, interpreters) =>
          run(module, node, interpreters);
        if (def.returnType) helperReturnTypes[helperName] = def.returnType;
        helperHasArgs[helperName] = def.argDefs.length > 0;
        helperArgDefs[helperName] = def.argDefs.map((a) => ({
          name: a.name,
          type: a.type,
          ...(a.optional ? { optional: true } : {}),
          ...(a.rest ? { rest: true } : {}),
          ...(a.description ? { description: a.description } : {}),
        }));
      }
    }

    super(
      {
        name: alias,
        commands,
        helpers,
        helperReturnTypes,
        helperHasArgs,
        helperArgDefs,
        helperOnchain: Object.fromEntries(
          [...onchainDefs.keys()].map((name) => [name, true]),
        ),
      },
      context,
    );
    this.canonicalName = canonicalName;
    this.onchainDefs = onchainDefs;
  }
}

/** Wrap interpreters so `origin` propagates into every nested
 *  `interpretNode`/`interpretNodes` call of a module def body. Explicit
 *  per-call options keep precedence for other fields. */
function withOrigin(
  interpreters: NodesInterpreters,
  origin: ExecutionOrigin,
): NodesInterpreters {
  return {
    ...interpreters,
    origin,
    interpretNode: (n, options) =>
      interpreters.interpretNode(n, { origin, ...options }),
    interpretNodes: (nodes, sequentally, options) =>
      interpreters.interpretNodes(nodes, sequentally, { origin, ...options }),
  };
}
