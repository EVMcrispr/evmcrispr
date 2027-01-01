import type {
  Action,
  BlockExpressionNode,
  CommandExpressionNode,
  DefHelperValue,
  DefValue,
  HelperFunctionNode,
  Module,
  Node,
  NodesInterpreters,
} from "@evmcrispr/sdk";
import {
  BindingsSpace,
  BreakSignal,
  ContinueSignal,
  defineCommand,
  ErrorException,
  NodeType,
  ReturnSignal,
  signatureOf,
  unknownType,
} from "@evmcrispr/sdk";
import {
  isLiveInDefinition,
  plainForm,
  withSmartLoopBoundary,
} from "@evmcrispr/sdk/onchain/compiler";
import type Std from "..";
import { bindDefinitionArgs, definitionValue } from "../utils/definitionArgs";
import {
  buildEvmlModule,
  checkEvmlModuleName,
  registerEvmlModule,
} from "../utils/evmlModules";
import { inferTypes } from "../utils/inferTypes";
import { parseSignature } from "../utils/parseSignature";

const { DEF } = BindingsSpace;

/** Every type of the signature is checked, the one it gives a result too. */
type Strict = { result?: string };

function buildDef(
  name: string,
  definition: Omit<DefValue, "run">,
  strict?: Strict,
): DefValue {
  const {
    argDefs: paramDefs,
    optDefs = [],
    bodyNode,
    returnAbiType,
  } = definition;
  const isHelper = definition.kind === "helper";
  // What was inferred is a guess, and is not checked.
  const declaredType = strict?.result ?? "any";
  const run = async (
    module: Module,
    callNode: HelperFunctionNode | CommandExpressionNode,
    interpreters: NodesInterpreters,
  ): Promise<any> => {
    const { interpretNode } = interpreters;
    module.bindingsManager.enterScope();
    try {
      const given = await bindDefinitionArgs(
        module,
        interpreters,
        callNode,
        definition,
        name,
        !!strict,
      );
      if (isHelper) {
        return definitionValue(
          module,
          !!strict,
          {
            name: `the result of @${name}`,
            type: declaredType,
            abiType: returnAbiType,
          },
          await interpretNode(bodyNode),
        );
      }

      await interpreters.box?.given(
        definition.node,
        [...paramDefs, ...optDefs]
          .filter(({ type }) => type !== "keyword" && type !== "helper")
          .map(({ name, type, tokenNode }) => ({
            name,
            value: given.get(name),
            ...(type === "chain" ? { isChain: true } : {}),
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

  return { ...definition, run };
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

  const definition: Omit<DefValue, "run"> = {
    kind: isHelper ? "helper" : "command",
    argDefs: paramDefs,
    optDefs: isHelper ? [] : optDefs,
    bodyNode: body as Node,
    returnType: isHelper ? finalReturnType : undefined,
    returnAbiType,
    node,
  };
  const declared = strict ? { result: returnType } : undefined;
  const defValue = buildDef(name, definition, declared);

  if (isOnchain && defValue.kind === "helper") {
    defValue.plain = buildDef(
      name.slice(0, -1),
      { ...definition, bodyNode: plainForm(body as Node), node: undefined },
      declared,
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

export default defineCommand({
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
  async run(
    module: Std,
    { name, params: paramsArg, body },
    { node, interpreters },
  ) {
    const params = paramsArg?.value;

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
        !params ||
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
