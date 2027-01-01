import { defineCommand, ErrorException, happen, phrase } from "@evmcrispr/sdk";
import type Sim from "..";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "trigger",
  description:
    "Make something happen to a task in a fork simulation (an order is filled, or expires), as others would. Which events there are depends on the task: see the command that gives it.",
  batchable: false,
  args: [
    {
      name: "task",
      type: "task",
      description: "The task, as its command gave it with => [$name]",
    },
    {
      name: "event",
      type: "string",
      description: "What happens to it (e.g. fill, expire)",
    },
  ],
  opts: [
    {
      name: "received",
      type: "number",
      description: "What it receives, in base units, for an event that says so",
    },
    {
      name: "spent",
      type: "number",
      description: "What it spends, in base units, for an event that says so",
    },
    {
      name: "as",
      type: "address",
      description: "Who does it, for an event that somebody does",
    },
  ],
  async run(module: Sim, { task, event: { value: event } }, { opts, report }) {
    if (!module.mode)
      throw new ErrorException("trigger can only be used inside a fork block");
    const box = report.task(task.title);
    const given = Object.fromEntries(
      Object.entries(opts).filter(([, value]) => value !== undefined),
    );
    const outcome = await box.work(phrase("$event", { event }), () =>
      happen(task, event, given, report),
    );
    box.done(
      outcome
        ? phrase("$outcome (simulated)", { outcome: outcome.detail })
        : phrase("$event (simulated). It is still pending", { event }),
    );
  },
});
