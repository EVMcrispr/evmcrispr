/** Compile-time tests for what commands and helpers may report. `tsc` is
 *  the assertion. */
import { defineCommand } from "../../src/utils/defineCommand";
import { defineHelper } from "../../src/utils/defineHelper";
import { passOn } from "../../src/utils/passOn";
import { phrase } from "../../src/utils/phrase";
import { text } from "../../src/utils/value";

export const command = defineCommand({
  name: "noisy",
  description: "says things",
  args: [],
  async run(_module, { name }: { name?: string }, { report }) {
    report.note("Already done");
    report.warn(phrase("$name is gone", { name }));
    report.exact("Signed message", String(name));
    report.busy("Compiling", { done: 1 });
    report.busy(phrase("Compiling $name", { name }));
    report.busy(null);
    if (report.simulation) return;
    // @ts-expect-error nothing cleaned it
    report.note(`${name} is gone`);
    // @ts-expect-error nothing cleaned it
    report.busy(`Compiling ${name}`);
  },
});

export const helper = defineHelper({
  name: "noisy",
  description: "says things",
  returnType: "string",
  args: [],
  async run(_module, _args, { report }) {
    report.note("Already done");
    report.busy("Compiling");
    // @ts-expect-error a helper has no boxes
    void report.task;
    // @ts-expect-error a helper has no boxes
    void report.entry;
    return text("done");
  },
});
const action = { to: "0x000000000000000000000000000000000000dEaD" } as const;
const described = { name: "sender", description: "sends", args: [] };

export const named = defineCommand({
  ...described,
  run: async (_module, _args, { report }) =>
    report.task("Send it").send("send", action),
});

export const passing = defineCommand({
  ...described,
  run: async () => passOn([action]),
});

export const unnamed = defineCommand({
  ...described,
  // @ts-expect-error nothing says what it sends
  run: async () => [action],
});
