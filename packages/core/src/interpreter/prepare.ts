import type { Action, Module, Task } from "@evmcrispr/sdk";
import { ErrorException, failureText } from "@evmcrispr/sdk";
import type { ExpressionInput, StepValue } from "@evmcrispr/sdk/onchain";
import {
  captured,
  checkStepValue,
  stepValues,
} from "@evmcrispr/sdk/onchain/compiler";

/** Steps in the order they are written. */
interface Steps {
  outer?: Steps;
  list: Step[];
  captured: Set<unknown>;
}

type Step =
  | { kind: "capture"; value: StepValue<unknown> }
  | {
      kind: "act";
      inputs: readonly ExpressionInput[];
      actions: (...inputs: unknown[]) => Action | Action[];
    }
  | { kind: "when"; condition: ExpressionInput; steps: Steps }
  | {
      kind: "each";
      items: ExpressionInput | readonly unknown[];
      declare: (item: unknown) => void;
      max: number;
      name?: (item: any) => string;
      within: Steps;
    };

const stepsIn = (outer?: Steps): Steps => ({
  outer,
  list: [],
  captured: new Set(),
});

type Declares = Pick<Task, "capture" | "onFork" | "when" | "forEach">;

/** What a task does on a fork: first declared, then done. */
export class Preparation {
  #steps = stepsIn();
  #declaring = false;
  readonly #module: Module;
  readonly #count: (done: number, total: number) => void;

  constructor(module: Module, count: (done: number, total: number) => void) {
    this.#module = module;
    this.#count = count;
  }

  /** What the callbacks of the task say while they are called. */
  readonly declares: Declares = {
    capture: <R>(of: ExpressionInput) => {
      this.#check(of);
      const value = captured<R>(of);
      this.#add({ kind: "capture", value });
      this.#steps.captured.add(value);
      return value;
    },
    onFork: (inputs, actions) => {
      for (const input of inputs) this.#check(input);
      this.#add({ kind: "act", inputs, actions });
    },
    when: (condition, declare) => {
      this.#check(condition);
      const steps = stepsIn(this.#steps);
      this.#add({ kind: "when", condition, steps });
      this.#within(steps, declare);
    },
    forEach: (items, declare, { max, name }) => {
      if (!Array.isArray(items)) this.#check(items as ExpressionInput);
      this.#add({
        kind: "each",
        items,
        declare: declare as (item: unknown) => void,
        max,
        name,
        within: this.#steps,
      });
    },
  };

  #add(step: Step): void {
    if (!this.#declaring)
      throw new ErrorException(
        "a task changes a fork only inside what it prepares",
      );
    this.#steps.list.push(step);
  }

  #within(steps: Steps, declare: () => void): void {
    const outer = this.#steps;
    const was = this.#declaring;
    this.#steps = steps;
    this.#declaring = true;
    try {
      declare();
    } finally {
      this.#steps = outer;
      this.#declaring = was;
    }
  }

  #check(input: ExpressionInput): void {
    checkStepValue(input, (value) => {
      for (let at: Steps | undefined = this.#steps; at; at = at.outer)
        if (at.captured.has(value)) return;
      throw new ErrorException(
        "a captured value is known only inside the branch that captured it, and after it",
      );
    });
  }

  /** Reads what `declare` says and does it. */
  async run<R>(declare: () => StepValue<R> | void): Promise<R> {
    const { simulation } = this.#module.context;
    if (!simulation)
      throw new ErrorException("only a simulation prepares a chain");
    const steps = this.#steps;
    let result: StepValue<R> | void;
    this.#within(steps, () => {
      result = declare();
      if (result) this.#check(result);
    });
    const values = stepValues(this.#module);
    return simulation.attempt(async (execute) => {
      const act = async (action: Action) => {
        this.#module.context.signal?.throwIfAborted();
        await execute(action);
        values.changed();
      };
      await this.#do(steps, values, act, true);
      return (result && (await values.plain(result))) as R;
    });
  }

  async #do(
    { list }: Steps,
    values: ReturnType<typeof stepValues>,
    act: (action: Action) => Promise<void>,
    outermost = false,
  ): Promise<void> {
    for (const step of list) {
      this.#module.context.signal?.throwIfAborted();
      switch (step.kind) {
        case "capture":
          await values.capture(step.value);
          break;
        case "act": {
          const inputs = await Promise.all(step.inputs.map(values.plain));
          for (const action of [step.actions(...inputs)].flat())
            await act(action);
          break;
        }
        case "when": {
          const holds = await values.plain(step.condition);
          if (typeof holds !== "boolean")
            throw new ErrorException("a condition must be a boolean");
          if (holds) await this.#do(step.steps, values, act);
          break;
        }
        case "each": {
          const { max, name } = step;
          const items = (
            Array.isArray(step.items)
              ? step.items
              : await values.plain(step.items as ExpressionInput)
          ) as unknown[];
          if (items.length > max)
            throw new ErrorException(
              `a list of ${items.length} items, and ${max} is the most`,
            );
          // Each is said whole before the first one is done.
          const bodies = items.map((item) => {
            const steps = stepsIn(step.within);
            this.#within(steps, () => step.declare(item));
            return steps;
          });
          for (const [i, body] of bodies.entries()) {
            try {
              await this.#do(body, values, act);
            } catch (err) {
              if (!name || this.#module.context.signal?.aborted) throw err;
              throw new ErrorException(
                `${name(items[i])}: ${failureText(err)}`,
              );
            }
            if (outermost) this.#count(i + 1, items.length);
          }
        }
      }
    }
  }
}
