import { defineCommand, ExitSignal } from "@evmcrispr/sdk";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "exit",
  description: "Stop script execution immediately.",
  batchable: false,
  args: [],
  async run(): Promise<never> {
    // Interpret-time signal: unwinds the whole interpretation (through
    // loops and def bodies) and is caught by `executeScript`, which
    // reports a clean stop rather than an error.
    throw new ExitSignal();
  },
});
