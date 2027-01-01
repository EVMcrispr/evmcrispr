import type {
  Action,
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
} from "@evmcrispr/sdk";
import {
  BindingsSpace,
  BreakSignal,
  ContinueSignal,
  checkOpts,
  conformToAbi,
  defineCommand,
  ErrorException,
  NodeType,
  partitionHelperArgs,
  ReturnSignal,
  signatureOf,
  unknownType,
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
  isLiveInDefinition,
  plainForm,
  variablesOf,
  withSmartCompileContext,
  withSmartLoopBoundary,
} from "@evmcrispr/sdk/onchain/compiler";
import type { AbiParameter } from "viem";
import type Std from "..";
import {
  buildEvmlModule,
  checkEvmlModuleName,
  registerEvmlModule,
} from "../utils/evmlModules";
import { inferTypes } from "../utils/inferTypes";
import { parseSignature } from "../utils/parseSignature";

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

/** Every type of the signature is checked, the one it gives a result too. */
type Strict = { result?: string };

/** What errors call a parameter or an option. */
const labelOf = (def: ArgDef | OptDef, options: readonly OptDef[]): string =>
  options.includes(def as OptDef) ? `--${def.name}` : `<${def.name}>`;

function buildDef(
  kind: "helper",
  name: string,
  paramDefs: ArgDef[],
  returnTypeOrOptDefs: string | undefined,
  bodyNode: Node,
  returnAbiType: AbiParameter | undefined,
  strict?: Strict,
): DefValue;
function buildDef(
  kind: "command",
  name: string,
  paramDefs: ArgDef[],
  returnTypeOrOptDefs: OptDef[],
  bodyNode: Node,
  returnAbiType: undefined,
  strict?: Strict,
): DefValue;
function buildDef(
  kind: "command" | "helper",
  name: string,
  paramDefs: ArgDef[],
  returnTypeOrOptDefs: string | undefined | OptDef[],
  bodyNode: Node,
  returnAbiType?: AbiParameter,
  strict?: Strict,
): DefValue {
  const isHelper = kind === "helper";
  const returnType = isHelper
    ? (returnTypeOrOptDefs as string | undefined)
    : undefined;
  // What was inferred is a guess, and is not checked.
  const declaredType = strict?.result ?? "any";
  const optDefs = isHelper ? [] : (returnTypeOrOptDefs as OptDef[]);

  const run = async (
    module: Module,
    callNode: HelperFunctionNode | CommandExpressionNode,
    interpreters: NodesInterpreters,
  ): Promise<any> => {
    const { interpretNode } = interpreters;
    const typed = (
      { name, type, abiType }: Pick<ArgDef, "name" | "type" | "abiType">,
      value: unknown,
    ) => {
      if (abiType)
        return conformToAbi(name, abiType, value, (type, live) =>
          smartValueAs(module, type, live),
        );
      if (strict && type !== "any" && !isRuntimeValue(value))
        validateArgType(name, value, type, module.types);
      return value;
    };
    const interpretArgument = async (node: Node, def: ArgDef | OptDef) => {
      const label = { ...def, name: labelOf(def, optDefs) };
      if (isHelper || !interpreters.batchContext?.smartState)
        return typed(label, await interpretNode(node));
      // Read once, where the call is, as `set` does: whatever the body
      // changes, its parameter stays the value it was given.
      const ctx = defaultCompileCtx(module, interpreters);
      const value = await interpretSmartValue(ctx, node);
      return withSmartCompileContext(module, ctx, async () =>
        readAtOnce(bodyNode, def.name)
          ? typed(label, value)
          : snapshotSmartValue(module, typed(label, value)),
      );
    };
    /** What a parameter or an option is when it is not given. */
    const interpretDefault = (node: Node, def: ArgDef | OptDef) => {
      const names = variablesOf(node);
      return module.bindingsManager.asInScript(names, () =>
        interpretArgument(node, def),
      );
    };
    if (!isHelper && "returnCapture" in callNode && callNode.returnCapture)
      throw new ErrorException(
        "capture the declared protocol call inside the user-defined command body",
      );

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
    const requiredCount = countDefs.filter(
      (p) => !p.optional && !p.rest,
    ).length;
    const totalFixed = countDefs.filter((p) => !p.rest).length;
    const hasRest = countDefs.some((p) => p.rest);
    const hasOptional = countDefs.some((p) => p.optional);

    const argCount = positional.length;
    if (hasRest) {
      if (argCount < requiredCount) {
        throw new ErrorException(
          `${name} expects at least ${requiredCount} argument(s), got ${argCount}`,
        );
      }
    } else if (hasOptional) {
      if (argCount < requiredCount || argCount > totalFixed) {
        throw new ErrorException(
          `${name} expects ${requiredCount}-${totalFixed} argument(s), got ${argCount}`,
        );
      }
    } else if (argCount !== requiredCount) {
      throw new ErrorException(
        `${name} expects ${requiredCount} argument(s), got ${argCount}`,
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
          value as any,
          space,
          false,
          undefined,
          true,
        );
      if (strict) bound.push(set);
      else set();
    };

    module.bindingsManager.enterScope();
    try {
      for (let i = 0; i < paramDefs.length; i++) {
        const def = paramDefs[i];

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
          const helperNode = argNode as HelperFunctionNode;
          const proxyDef: DefValue = {
            kind: "helper",
            run: async (
              _mod: Module,
              proxyCall: HelperFunctionNode,
              ints: NodesInterpreters,
            ) => {
              const syntheticCall = {
                ...helperNode,
                args: [...proxyCall.args, ...helperNode.args],
              };
              return await ints.interpretNode(syntheticCall);
            },
            argDefs: [],
            bodyNode: helperNode,
          };
          bind(`@${def.name}`, proxyDef, DEF);
          continue;
        }

        const bindKey = `$${def.name}`;
        if (def.rest) {
          const restValues = [];
          for (const restNode of positional.slice(cursor)) {
            restValues.push(await interpretArgument(restNode, def));
          }
          cursor = positional.length;
          given.set(def.name, restValues);
          bind(bindKey, restValues, USER);
        } else {
          const argNode = nodeFor(def);
          if (argNode || def.defaultNode) {
            const val = argNode
              ? await interpretArgument(argNode, def)
              : await interpretDefault(def.defaultNode as Node, def);
            given.set(def.name, val);
            bind(bindKey, val, USER);
          }
        }
      }

      if (!isHelper && "opts" in callNode) {
        const cmdNode = callNode as CommandExpressionNode;
        for (const optDef of optDefs) {
          const opt = cmdNode.opts.find((o) => o.name === optDef.name);
          if (opt || optDef.defaultNode) {
            const val = opt
              ? await interpretArgument(opt.value, optDef)
              : await interpretDefault(optDef.defaultNode as Node, optDef);
            given.set(optDef.name, val);
            bind(`$${optDef.name}`, val, USER);
          }
        }
      }

      for (const set of bound) set();

      if (!isHelper)
        await interpreters.box?.given(
          built.node,
          [...paramDefs, ...optDefs]
            .filter(({ type }) => type !== "keyword" && type !== "helper")
            .map(({ name, tokenNode }) => ({
              name,
              value: given.get(name),
              ...(tokenNode
                ? {
                    // Outside the batch: it is only read to be shown.
                    token: () =>
                      interpretNode(tokenNode, { batchContext: undefined }),
                  }
                : {}),
            })),
          interpreters.origin,
        );

      if (isHelper) {
        return typed(
          {
            name: `the result of @${name}`,
            type: declaredType,
            abiType: returnAbiType,
          },
          await interpretNode(bodyNode),
        );
      }

      try {
        return await withSmartLoopBoundary(
          module,
          interpreters,
          async () =>
            (await interpretNode(bodyNode as BlockExpressionNode, {
              actionCallback: interpreters.actionCallback,
              box: interpreters.box,
            })) as Action[],
        );
      } catch (err) {
        // `def return` exits this command body; the signal carries the
        // actions the body produced before it.
        if (err instanceof ReturnSignal) return err.actions as Action[];
        // A def body is a boundary for loop signals: a `loop break` inside
        // the body must not escape into a loop at the call site.
        if (err instanceof BreakSignal || err instanceof ContinueSignal) {
          throw new ErrorException(err.message);
        }
        throw err;
      }
    } finally {
      module.bindingsManager.exitScope();
    }
  };

  const built = {
    kind,
    run,
    argDefs: paramDefs,
    optDefs,
    returnType,
    bodyNode,
  } as DefValue;
  return built;
}

/** What a `def` with a name, a signature and a body defines, and the name it
 *  is bound to. */
export function definitionFrom(
  module: Module,
  node: CommandExpressionNode,
): { bindKey: string; defValue: DefValue } {
  const [nameNode, , body] = node.args;
  const name = String(
    nameNode.type === NodeType.HelperFunctionExpression
      ? (nameNode as HelperFunctionNode).name
      : nameNode.value,
  );
  const signature =
    signatureOf(node.args[1]) ?? parseSignature(String(node.args[1].value));
  const {
    params: paramDefs,
    opts: optDefs,
    returnType,
    returnAbiType,
    strict,
  } = signature;
  const isHelper = node.args[0].type === NodeType.HelperFunctionExpression;
  if (strict) {
    const loaded = [module, ...module.context.modules];
    const wrong = unknownType(node.args[1], (type) =>
      loaded.some(({ types }) => type in types),
    );
    if (wrong) throw new ErrorException(wrong);
  }
  const word = isHelper && paramDefs.find((p) => p.type === "keyword");
  if (word)
    throw new ErrorException(
      `the arguments of a helper have no words between them: "${word.name}" is only for commands`,
    );
  if (strict && !isHelper && returnType)
    throw new ErrorException(
      "a command gives no result: write its block after the list",
    );
  /** A `def @name!` defines an ON-CHAIN helper: its body is made of `!`
   *  helpers, which compile to calldata and have no off-chain face. */
  const isOnchain = isHelper && name.endsWith("!");

  let finalReturnType = returnType;

  const needsInference =
    isHelper &&
    (paramDefs.some((p) => p.type === "any" && !p.abiType) || !returnType);

  // Type inference walks the body expecting helpers it can reason about
  // off-chain, and an on-chain body is made of compile-only ones. Rather
  // than infer something unreliable, ask for the signature.
  if (isOnchain && needsInference) {
    const missing = paramDefs
      .filter((p) => p.type === "any" && !p.abiType)
      .map((p) => `$${p.name}`);
    throw new ErrorException(
      `def @${name} needs a fully typed signature${
        missing.length
          ? ` — ${missing.join(", ")} ${missing.length > 1 ? "have" : "has"} no type`
          : ""
      }${!returnType ? `${missing.length ? ", and" : " —"} the return type is missing` : ""}. An on-chain body compiles rather than runs, so its types cannot be inferred from it: write them out, e.g. def @${name} "$x!: number -> number" @calc!($x! * 2)`,
    );
  }

  if (needsInference) {
    const allModules = [module, ...module.context.modules];
    const inferred = inferTypes(body as Node, paramDefs, allModules);

    for (const p of paramDefs) {
      if (p.type === "any" && !p.abiType) {
        const resolved = inferred.paramTypes.get(p.name);
        if (resolved) p.type = resolved;
      }
    }
    if (!finalReturnType && inferred.returnType) {
      finalReturnType = inferred.returnType;
    }
  }

  const defValue = isHelper
    ? buildDef(
        "helper",
        name,
        paramDefs,
        finalReturnType,
        body as Node,
        returnAbiType,
        strict ? { result: returnType } : undefined,
      )
    : buildDef(
        "command",
        name,
        paramDefs,
        optDefs,
        body as Node,
        undefined,
        strict ? {} : undefined,
      );
  defValue.node = node;
  defValue.returnAbiType = returnAbiType;

  if (isOnchain && defValue.kind === "helper") {
    defValue.plain = buildDef(
      "helper",
      name.slice(0, -1),
      paramDefs,
      finalReturnType,
      plainForm(body as Node),
      returnAbiType,
      strict ? { result: returnType } : undefined,
    ) as DefHelperValue;
    // No off-chain face. The interpreter refuses a `!` def before it gets
    // this far, so this is the backstop for anything holding the DefValue
    // directly — it should never be the message a script author sees.
    defValue.run = async () => {
      throw new ErrorException(
        `@${name} is defined with a \`!\`, so it compiles into an assertion rather than running at script build time. Define it without the \`!\` to call it here`,
      );
    };
  }

  return { bindKey: isHelper ? `@${name}` : name, defValue };
}

export default defineCommand<Std>({
  smartSupport: {
    kind: "static",
    reason:
      "Definitions and signatures are build-time operations; command bodies expand inside smart blocks.",
  },
  name: "def",
  description:
    "Define a user command, helper, on-chain helper (`def @name!`), or module (`def module <name> ( ...defs )`), or return early from a command body (`def return`).",
  args: [
    { name: "name", type: ["command", "helper"] },
    {
      name: "params",
      type: "string",
      optional: true,
      description: "The signature: `[x: number  fee: number = 1] number`",
    },
    { name: "body", type: ["expression", "block"], optional: true },
  ],
  async run(module, { name, params, body }, { node, interpreters }) {
    // `def return` — exit the enclosing def command body early. The signal
    // is caught by the command-body runner in `buildDef`.
    if (name === "return" && node.args[0].type === NodeType.Bareword) {
      if (params !== undefined || body !== undefined) {
        throw new ErrorException('"def return" takes no arguments');
      }
      const smartState = interpreters.batchContext?.smartState;
      if (smartState && isLiveInDefinition(smartState))
        throw new ErrorException(
          "def return cannot depend on a condition decided on-chain: write what follows it in the other block of the if",
        );
      throw new ReturnSignal();
    }

    // `def module <name> ( ...defs )` defines an inline EVML module: its
    // defs become available as `name:cmd` / `@name:helper`, as if the
    // module was loaded.
    if (name === "module") {
      if (
        node.args[1]?.type !== NodeType.Bareword ||
        body?.type !== NodeType.BlockExpression
      ) {
        throw new ErrorException(
          '"module" is reserved — def module <name> ( ...defs ) defines a module',
        );
      }
      checkEvmlModuleName(module, params);
      const instance = await buildEvmlModule(
        module,
        body as BlockExpressionNode,
        params,
        params,
        interpreters,
      );
      registerEvmlModule(module, instance);
      return;
    }

    // `params` and `body` are optional in the arg schema only so the
    // argument-less `def return` form passes the shared arity check —
    // every definition form still requires both.
    if (params === undefined || body === undefined) {
      throw new ErrorException(
        "def expects <name> <params> <body> (or `def return` inside a command body)",
      );
    }

    const { bindKey, defValue } = definitionFrom(module, node);
    if (module.bindingsManager.hasBinding(bindKey, BindingsSpace.IMPORT)) {
      throw new ErrorException(
        `${bindKey} is already bound by a load import list`,
      );
    }

    module.bindingsManager.setBinding(
      bindKey,
      defValue,
      DEF,
      false,
      undefined,
      false,
    );
  },
});
