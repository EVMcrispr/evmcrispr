import {
  defineCommand,
  phrase,
  type TerminalAction,
  timeText,
} from "@evmcrispr/sdk";
import type Std from "..";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "wait",
  description:
    "Wait for a duration before executing the next action (fork simulations advance the chain's clock instead).",
  batchable: false,
  args: [
    {
      name: "duration",
      type: "number",
      fractional: true,
      description: "Time to wait, in time units (e.g. 30s, 1d)",
    },
  ],
  async run(_module: Std, { duration }, { report }) {
    const seconds = Number(duration);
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
