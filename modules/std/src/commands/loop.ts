import type { Action, BlockExpressionNode, Node, Value } from "@evmcrispr/sdk";
import {
  asCondition,
  BindingsSpace,
  BreakSignal,
  ContinueSignal,
  ControlFlowSignal,
  defineCommand,
  ErrorException,
  fieldItem,
  passOn,
  variableItem,
} from "@evmcrispr/sdk";
import {
  forEachSmartArray,
  isRuntimeValue,
  smartIterationLimit,
  smartValueElement,
  snapshotSmartValue,
} from "@evmcrispr/sdk/onchain";
import {
  defaultCompileCtx,
  interpretSmartValue,
  runSmartUntil,
  smartLoopControl,
  withSmartLoop,
} from "@evmcrispr/sdk/onchain/compiler";
import type Std from "..";

const { USER } = BindingsSpace;

const MAX_ITERATIONS = 10_000;

function checkIterations(count: number) {
  if (count > MAX_ITERATIONS)
    throw new ErrorException("loop: exceeded 10,000 iterations");
}

export default defineCommand({
  smartSupport: {
    kind: "runtime",
    reason:
      "Runtime loops and runtime-dependent break/continue compile to conditional steps; --max-iterations defaults to 32 (maximum 256).",
  },
  name: "loop",
  description:
    "Repeat a block: iterate over an array (`loop $x of $arr`), repeat until a condition is true (`loop until <condition>`), or exit/skip an iteration from inside the block (`loop break`, `loop continue`).",
  args: [
    {
      name: "variable",
      type: "variable",
      optional: true,
      description: "Loop variable, bound per element (iteration form)",
    },
    {
      name: "connector",
      type: "command",
      description:
        "Keyword `of` (iterate an array), `until` (repeat while false), `break` or `continue` (inside a loop block)",
    },
    {
      name: "value",
      runtime: true,
      type: "expression",
      optional: true,
      description: "Array to iterate over, or exit condition",
    },
    {
      name: "block",
      type: "block",
      optional: true,
      description: "Commands to repeat",
    },
  ],
  opts: [
    {
      name: "max-iterations",
      type: "number",
      description:
        "Maximum runtime iterations (default 32, at most 256); exceeding it reverts the batch",
    },
  ],
  completions: {
    variable: (ctx) => [
      fieldItem("until"),
      fieldItem("break"),
      fieldItem("continue"),
      ...ctx.bindings
        .getAllBindingIdentifiers({ spaceFilters: [USER] })
        .map(variableItem),
    ],
    connector: () => [fieldItem("of")],
  },
  async run(
    module: Std,
    { variable, connector, value, block },
    { interpreters, opts },
  ) {
    const { interpretNode, actionCallback } = interpreters;
    const blockOpts = { actionCallback };
    const actions: Action[] = [];

    // Control-flow forms: `loop break` / `loop continue`. The signal
    // unwinds to the nearest enclosing loop (def bodies are a boundary).
    if (connector === "break" || connector === "continue") {
      if (
        variable !== undefined ||
        value !== undefined ||
        block !== undefined
      ) {
        throw new ErrorException(`"loop ${connector}" takes no arguments`);
      }
      if (await smartLoopControl(module, connector)) return;
      throw connector === "break" ? new BreakSignal() : new ContinueSignal();
    }

    if (connector !== "of" && connector !== "until") {
      throw new ErrorException(
        `expected "of", "until", "break" or "continue", got "${connector}"`,
      );
    }

    if (block === undefined) {
      throw new ErrorException(`<block> must be a block expression`);
    }
    if (value === undefined) {
      throw new ErrorException(
        connector === "of"
          ? "<value> must be an array to iterate over"
          : "<value> must be an exit condition",
      );
    }

    // Interpret one pass of the block, translating control-flow signals:
    // return false when the loop should stop, true otherwise. A
    // signal carries the actions the interrupted iteration already produced.
    const runBlock = async (): Promise<boolean> => {
      try {
        actions.push(
          ...((await interpretNode(
            block as BlockExpressionNode,
            blockOpts,
          )) as Action[]),
        );
      } catch (err) {
        if (err instanceof BreakSignal || err instanceof ContinueSignal) {
          actions.push(...(err.actions as Action[]));
          return err instanceof ContinueSignal;
        }
        // A signal passing through (`def return`, `exit`) takes the
        // completed iterations' actions with it.
        if (err instanceof ControlFlowSignal) {
          err.actions = [...actions, ...err.actions];
        }
        throw err;
      }
      return true;
    };

    const readSmart = () =>
      interpretSmartValue(
        defaultCompileCtx(module, interpreters),
        value as Node,
      );
    const readValue = () =>
      interpreters.batchContext?.smartState
        ? readSmart()
        : interpretNode(value as Node);

    const scoped = async (run: () => Promise<void>) => {
      module.bindingsManager.enterScope();
      try {
        await run();
        return passOn(actions);
      } finally {
        module.bindingsManager.exitScope();
      }
    };

    return withSmartLoop(module, async (frame) => {
      const beginIteration = () => {
        if (frame) frame.iteration = undefined;
      };

      // Until form: `loop until <condition> ( ... )`
      if (connector === "until") {
        if (variable !== undefined) {
          throw new ErrorException(
            "the until form takes no loop variable (use `loop until <condition>`)",
          );
        }

        return scoped(async () => {
          for (let completed = 0; ; completed++) {
            beginIteration();
            checkIterations(completed + 1);
            const condition = await readValue();
            if (isRuntimeValue(condition) || frame?.runtimeControl) {
              // The first read decided to switch to a runtime loop. Reuse
              // it and charge only the iterations still available.
              let first = true;
              return runSmartUntil(
                module,
                async () => {
                  const result = first ? condition : await readSmart();
                  first = false;
                  return isRuntimeValue(result)
                    ? result
                    : asCondition(result, "<condition>");
                },
                runBlock,
                Math.max(
                  0,
                  smartIterationLimit(opts["max-iterations"]) - completed,
                ),
              );
            }
            if (asCondition(condition, "<condition>") || !(await runBlock()))
              return;
          }
        });
      }

      // Iteration form: `loop $x of <array> ( ... )`
      if (typeof variable !== "string") {
        throw new ErrorException("<variable> must be a $variable");
      }

      const runItem = (item: Value) => {
        module.bindingsManager.setBinding(
          variable,
          item,
          USER,
          false,
          undefined,
          true,
        );
        return runBlock();
      };
      let items = await readValue();
      if (isRuntimeValue(items)) {
        const source = items;
        const length = source.abiType.type.match(/\[(\d+)\]$/)?.[1];
        if (!length)
          return scoped(() =>
            forEachSmartArray(
              module,
              source,
              smartIterationLimit(opts["max-iterations"]),
              runItem,
              undefined,
              beginIteration,
            ),
          );
        smartIterationLimit(opts["max-iterations"], Number(length));
        items = Array.from({ length: Number(length) }, (_, i) =>
          smartValueElement(module, source, i),
        );
      }
      if (!Array.isArray(items))
        throw new ErrorException(`<value> must be an array, got ${items}`);

      checkIterations(items.length);
      const values = interpreters.batchContext?.smartState
        ? await snapshotSmartValue(module, items)
        : items;
      return scoped(async () => {
        for (const item of values) {
          beginIteration();
          if (!(await runItem(item))) break;
        }
      });
    });
  },
});
