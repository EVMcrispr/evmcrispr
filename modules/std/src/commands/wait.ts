import {
  defineCommand,
  ErrorException,
  Num,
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
  async run(_module: Std, { duration }, { report, interpreters }) {
    const time = Num(duration);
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
