import { ErrorException, NodeError } from "../errors";
import type { Module } from "../Module";
import type {
  CommandExpressionNode,
  DefValue,
  ExecutionOrigin,
  HelperFunction,
  ICommand,
  Node,
  NodesInterpreters,
} from "../types";
import { buildArgsLengthErrorMsg } from "./args";
import { computeCommandArity } from "./arity";
import { checkBatchRead } from "./batchRead";
import { checkOutputs } from "./defineCommand";
import { ofDefinition } from "./ofDefinition";
import type { ArgDef, OptDef } from "./schema";

/**
 * The commands and helpers of a module that are written in EVML, one file
 * each. Codegen puts their text and what their signature says in
 * `_generated.ts`: this makes them what `defineCommand` and `defineHelper`
 * make of the others. The text is read when a script first uses the name.
 */
interface EvmlDefinition {
  /** The text of the file. */
  source: string;
  description: string;
  argDefs: ArgDef[];
}

/** The definition in a file, read once by each module instance. */
function reader(source: string): (module: Module) => DefValue {
  const read = new WeakMap<Module, DefValue>();
  return (module) => {
    const known = read.get(module);
    if (known) return known;
    if (!module.context.readDefinition)
      throw new ErrorException("definitions in EVML cannot be read here");
    const def = module.context.readDefinition(module, source);
    read.set(module, def);
    return def;
  };
}

/** An error of a line of the file, said as one of the call: the place of that
 *  line means nothing in the script. */
function asOfTheCall(error: unknown): unknown {
  if (!(error instanceof NodeError)) return error;
  const said = new ErrorException(
    error.message.replace(/^(@?)(?:std:)?(\S*)\(\d+:\d+,\d+:\d+\): /, "$1$2: "),
  );
  said.cause = error;
  return said;
}

/** Runs a definition as its module: what is of the file is read with the
 *  settings of the module, and what is of the call with those of the script. */
async function runAs(
  def: DefValue,
  module: Module,
  node: any,
  interpreters: NodesInterpreters,
): Promise<any> {
  const origin: ExecutionOrigin = { kind: "module", module: module.name };
  const bindings = module.bindingsManager;
  bindings.enterScope("module");
  try {
    return await def.run(
      module,
      node,
      ofDefinition(def, interpreters, origin, asOfTheCall),
    );
  } finally {
    bindings.exitScope();
  }
}

function checkCount(argDefs: ArgDef[], args: Node[]): void {
  const arity = computeCommandArity(argDefs, args);
  if (arity.isError)
    throw new ErrorException(
      buildArgsLengthErrorMsg(arity.effectiveArgCount, arity.comparison),
    );
}

export function evmlCommand({
  source,
  description,
  argDefs,
  optDefs = [],
}: EvmlDefinition & { optDefs?: OptDef[] }): ICommand<any> {
  const definition = reader(source);
  return {
    description,
    argDefs,
    optDefs,
    smartSupport: [...argDefs, ...optDefs].some((field) => field.runtime)
      ? { kind: "runtime" }
      : {
          kind: "static",
          reason: "What it is given is known when the batch is written.",
        },
    definition,
    async run(module: Module, c: CommandExpressionNode, interpreters) {
      checkCount(argDefs, c.args);
      checkOutputs(c, `${module.name}:${c.name}`);
      const smart = interpreters.batchContext?.smartState;
      const steps = smart?.plan.steps ?? [];
      const before = steps.length;
      const { returnCapture, ...call } = c;
      if (returnCapture && !smart)
        throw new ErrorException(
          "-> [...] return capture is only valid inside a smart batch",
        );
      const actions = await runAs(
        definition(module),
        module,
        call,
        interpreters,
      );
      // Said as the line of the script, not as those of the file.
      const calls: number[] = [];
      steps.forEach((step, i) => {
        if (i < before || step.line === undefined) return;
        step.label = `${module.name}:${c.name}`;
        step.line = c.loc?.start.line;
        calls.push(i);
      });
      // Named here, for the block of the script: the body has ended.
      if (smart && returnCapture) {
        if (calls.length !== 1)
          throw new ErrorException(
            `return capture takes the result of one call, and ${module.name}:${c.name} makes ${calls.length}`,
          );
        smart.capture(module, returnCapture, calls[0]);
      }
      return actions;
    },
  };
}

export function evmlHelper({
  name,
  source,
  description,
  argDefs,
  batchable,
}: EvmlDefinition & {
  name: string;
  batchable?: boolean;
}): HelperFunction<any> {
  const definition = reader(source);
  const helper: HelperFunction<Module> = async (module, h, interpreters) => {
    const def = definition(module);
    const face = def.kind === "helper" ? (def.plain ?? def) : def;
    if (h.name.endsWith("!"))
      throw new ErrorException(
        `@${h.name} evaluates on-chain and is only valid inside an on-chain expression`,
      );
    if (batchable === false) checkBatchRead(interpreters, name);
    checkCount(argDefs, h.args);
    return runAs(face, module, h, interpreters);
  };
  return Object.assign(helper, {
    description,
    args: argDefs,
    batchable,
    definition,
  });
}
