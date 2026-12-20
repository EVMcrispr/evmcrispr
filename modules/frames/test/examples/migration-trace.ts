import type { FrameMigration } from "../../src";

// Preserve the simulator's opcode filter. Collect only the final VERIFY trace,
// including attempts denied before HASCLAIM.
export function traceVerification(open: FrameMigration["openFork"]) {
  const traces: { reads: string[]; writes: string[]; gas: string }[] = [];
  const openFork: FrameMigration["openFork"] = async (...args) => {
    const next = await open(...args);
    return () => {
      const sim = next();
      const call = sim.call;
      sim.call = async (q) => {
        const { observe } = q;
        if (!q.isStatic || !observe) return call(q);
        const result = await call({ ...q, observe: [...observe, 0x54, 0x55] });
        const steps = result.steps ?? [];
        const addresses = (opcode: number) => [
          ...new Set(
            steps
              .filter((s) => s.opcode === opcode)
              .map((s) => s.address.toLowerCase()),
          ),
        ];
        traces.push({
          reads: addresses(0x54),
          writes: addresses(0x55),
          gas: String(result.gasUsed),
        });
        return {
          ...result,
          steps: steps.filter((s) => observe.includes(s.opcode)),
        };
      };
      return sim;
    };
  };
  return { openFork, traces };
}
