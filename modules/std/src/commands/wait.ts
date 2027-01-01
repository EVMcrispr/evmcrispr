import type {
  CommandReport,
  NodesInterpreters,
  TaskEnd,
  TaskReference,
} from "@evmcrispr/sdk";
import {
  checkReal,
  defineCommand,
  detailOf,
  ErrorException,
  endLive,
  happen,
  Num,
  phrase,
  simulatedOutcome,
  type TaskOutcome,
  type TerminalAction,
  taskOf,
  timeText,
} from "@evmcrispr/sdk";
import type Std from "..";
import { WAIT_ERRORS } from "../wait-errors";

/** What a simulation makes of it: that it goes well, unless it ended. */
async function simulate(
  task: TaskReference,
  report: CommandReport,
): Promise<TaskOutcome> {
  const known = simulatedOutcome(task);
  if (known) return known;
  const { noun, completes } = task.kind;
  const box = report.task(task.title);
  const outcome = await box.work(phrase("wait for it"), () =>
    happen(task, completes, {}, report),
  );
  if (!outcome) throw new ErrorException(`the ${noun} is still pending`);
  box.done(phrase("$outcome (simulated)", { outcome: outcome.detail }));
  return outcome;
}

/** Follows it to its end: undefined when `seconds` passed first. */
async function follow(
  task: TaskReference,
  report: CommandReport,
  signal: AbortSignal | undefined,
  seconds: number | undefined,
): Promise<TaskEnd | undefined> {
  const until = seconds === undefined ? undefined : Date.now() + seconds * 1000;
  // Followed already, in its own box. What was said before this line may have
  // another stage since, unless it was the last one.
  const early = await Promise.race([task.followed, undefined]);
  if (early?.end && !early.next) return early;
  if (task.followed && !early) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    const late = Symbol();
    try {
      const ended = await Promise.race([
        task.followed,
        new Promise<typeof late>((resolve) => {
          if (until !== undefined)
            timer = setTimeout(() => resolve(late), until - Date.now());
        }),
        new Promise<never>((_, reject) => {
          cancel = () => reject(new ErrorException("Execution cancelled"));
          if (signal?.aborted) cancel();
          signal?.addEventListener("abort", cancel);
        }),
      ]);
      if (ended === late) return undefined;
      if (ended?.end) return ended;
    } finally {
      clearTimeout(timer);
      if (cancel) signal?.removeEventListener("abort", cancel);
    }
  }
  // Nobody does, or not to its end.
  let last: TaskEnd | undefined;
  const { atMost, ...reading } = task.reading();
  try {
    await report.task(task.title).until(1, {
      ...reading,
      ...(until === undefined ? { atMost } : { deadline: until }),
      read: (...given) => {
        const next = reading.read(...given);
        return async () => {
          const stage = await next();
          last = stage;
          return stage;
        };
      },
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (!last?.end && (until === undefined || Date.now() < until)) throw err;
  }
  if (!last?.end) return undefined;
  endLive(task, last);
  task.followed = Promise.resolve(last);
  return last;
}

const isRun = (interpreters: NodesInterpreters) =>
  interpreters.actionCallback !== undefined;

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "wait",
  description:
    "Wait for a duration, or with `for` until a task that a command gave (an order, a transfer) has ended well. In a fork simulation a duration moves the chain's clock, and a task that is pending is made to end well.",
  batchable: false,
  errors: WAIT_ERRORS,
  outputs: [
    {
      name: "result",
      rest: true,
      description: "What the task gives: see the command that starts it",
    },
  ],
  args: [
    { name: "for", type: "keyword", optional: true },
    {
      name: "duration",
      type: ["number", "task"],
      fractional: true,
      description:
        "Time to wait, in time units (e.g. 30s, 1d), or after `for` the task",
    },
  ],
  opts: [
    {
      name: "timeout",
      type: "number",
      fractional: true,
      description:
        "Time after which to stop waiting for the task, which goes on",
    },
  ],
  async run(
    module: Std,
    { for: isTask, duration },
    { opts, node, output, fail, report, interpreters },
  ) {
    const task = taskOf(duration);
    if (isTask) {
      if (!task)
        throw new ErrorException(
          "`wait for` needs a task, which a command gives with => [$name]",
        );
      if (interpreters.simulation) {
        const { detail, refusal, value } = await simulate(task, report);
        if (refusal) fail(refusal, await detailOf(task, detail));
        output("result", value ?? []);
        return;
      }
      if (!isRun(interpreters))
        throw new ErrorException(
          `how the ${task.kind.noun} ends is known when the script runs, and what follows depends on it`,
        );
      checkReal(task);
      const seconds =
        opts.timeout === undefined ? undefined : Num(opts.timeout).toNumber();
      const ended = await follow(task, report, module.context.signal, seconds);
      if (!ended)
        fail("Timeout", `The ${task.kind.noun} has not ended: it goes on`);
      const { end, next, refusal, detail, value } = ended!;
      if (next === "later")
        throw new ErrorException(
          `the ${task.kind.noun} is too far from its end to wait for it: ${await detailOf(task, detail)}`,
        );
      if (end !== "done") {
        const why = await detailOf(task, detail);
        if (refusal) fail(refusal, why);
        throw new ErrorException(why);
      }
      output("result", value ?? []);
      return;
    }
    if (task)
      throw new ErrorException(
        `a duration is expected: to wait until the ${task.kind.noun} ends write \`wait for $name\``,
      );
    if (node.outputCapture)
      throw new ErrorException("waiting for a duration gives nothing");
    if (opts.timeout !== undefined)
      throw new ErrorException("--timeout goes with `wait for`");
    const time = Num(duration as Num);
    if (time.num < 0n)
      throw new ErrorException("wait needs a nonnegative duration");
    const ms = time.mul(Num(1000n)).ceilBigInt();
    if (ms > BigInt(Number.MAX_SAFE_INTEGER))
      throw new ErrorException(
        "wait duration exceeds the safe range in milliseconds",
      );
    // Never let the next action start early. Fork timestamps are whole seconds.
    const seconds = interpreters.simulation
      ? Number(time.ceilBigInt())
      : Number(ms) / 1000;
    const wait: TerminalAction = {
      type: "terminal",
      command: "wait",
      args: { seconds },
    };
    return report
      .task(phrase("Wait $time", { time: timeText(seconds) }))
      .send("wait", wait, { noun: "wait" });
  },
});
