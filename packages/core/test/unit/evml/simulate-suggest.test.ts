import { beforeEach, expect, it } from "bun:test";
import {
  defineCommand,
  defineModule,
  type SimulationScope,
  type Suggestion,
} from "@evmcrispr/sdk";
import { createEvml } from "../../../src/evml/tag";

const SUGGESTION: Suggestion = {
  line: "assert [1 == 1]",
  description: "d",
  kind: "state",
  module: "t",
  event: "e",
  emitter: "0x00000000000000000000000000000000000a0001",
};

/** What each simulation was asked, as the sim module sees it. */
let opened: { options: object; suggest: unknown }[] = [];
beforeEach(() => {
  opened = [];
});
const scope = (): SimulationScope => ({
  success: true,
  actions: [],
  chains: {
    1: {
      transactions: [],
      gas: { used: 0n, paid: 0n, byPayer: {} },
      suggestions: [SUGGESTION],
    },
  },
  pendingTasks: [],
  forks: [],
});
const fork = defineCommand({
  name: "fork",
  description: "stand-in",
  args: [{ name: "block", type: "block", description: "" }],
  async run(module, { block }, { interpreters }) {
    const around = module.context.simulation!;
    const inside = scope();
    around.scope.forks.push(inside);
    module.context.simulation = { ...around, scope: inside };
    await interpreters.interpretNode(block as never, {
      simulation: true,
      actionCallback: async () => undefined,
    });
    module.context.simulation = around;
  },
});
class Sim extends defineModule({
  name: "sim",
  commands: {
    fork: { load: async () => ({ default: fork }) },
  },
}) {
  async openSimulation({ body: _, report: __, ...options }: never) {
    const root = scope();
    opened.push({ options, suggest: this.context.suggest });
    this.context.simulation = { mode: "stub", scope: root } as never;
    return {
      execute: async () => undefined,
      close: async () => root,
    };
  }
}

const evml = createEvml();
evml.use(Sim);

it("runs the script as it is written in one simulation, whatever it loads", async () => {
  for (const [script, forks] of [
    ["# load sim\n# sim:fork\nprint hi", 0],
    ['print "load sim and sim:fork"', 0],
    ["print hi\nload sim [fork>try]\nprint ok", 0],
    ["std:load   sim [fork>try]\ntry (\n print hi\n)", 1],
    ['load "sim"\nsim:fork (\n print hi\n)', 1],
  ] as const) {
    opened = [];
    const result = await evml.script(script).simulate({ suggest: true });
    expect(result.error).toBeUndefined();
    expect(opened).toHaveLength(1);
    expect(result.forks).toHaveLength(forks);
    expect(result.chains[1].suggestions).toEqual([SUGGESTION]);
  }
});

it("names a line as the script has it", async () => {
  const result = await evml
    .script("# a comment\n\nprint $missing")
    .simulate({ blockNumber: 5 });
  expect(result.success).toBe(false);
  expect(result.error).toContain("(3:");
});

it("gives each scope its own actions", async () => {
  const send = (who: number) =>
    `send 0x${String(who).padStart(40, "0")} --value 1`;
  const result = await evml
    .with({ account: SUGGESTION.emitter })
    .script(`load sim\n${send(1)}\nsim:fork (\n ${send(2)}\n)\n${send(3)}`)
    .simulate();
  expect(result.error).toBeUndefined();
  const to = (actions: readonly object[]) =>
    actions.map((a) => Number((a as { to: string }).to));
  expect(to(result.actions)).toEqual([1, 3]);
  expect(to(result.forks[0].actions)).toEqual([2]);
});

it("passes what the host asks, and refuses what it cannot mean", async () => {
  await evml
    .script("print hi")
    .simulate({ blockNumber: 0, using: "ethereumjs", authToken: "a/b/c" });
  expect(opened[0].options).toEqual({
    blockNumber: 0,
    using: "ethereumjs",
    authToken: "a/b/c",
  });
  for (const [options, says] of [
    [{ from: "0x" }, "from"],
    [{ from: `${SUGGESTION.emitter} --on gnosis` }, "from"],
    [{ using: "unknown" }, "using"],
    [{ blockNumber: 1.5 }, "blockNumber"],
    [{ blockNumber: -1 }, "blockNumber"],
  ] as const) {
    const result = await evml.script("print hi").simulate(options as never);
    expect(result.success).toBe(false);
    expect(result.error).toContain(says);
  }
  expect(opened).toHaveLength(1);
});

it("asks for suggestions only when told to, with a sane tolerance", async () => {
  await evml.script("print hi").simulate();
  expect(opened[0].suggest).toBeUndefined();
  for (const [given, used] of [
    [Number.NaN, 1],
    [-1, 0],
    [250, 100],
    [5, 5],
    [undefined, 1],
  ]) {
    opened = [];
    await evml.script("print hi").simulate({
      suggest: { tolerance: given, executor: SUGGESTION.emitter },
    });
    expect(opened[0].suggest).toEqual({
      tolerance: used,
      executor: SUGGESTION.emitter,
    });
  }
  opened = [];
  await evml.script("print hi").simulate({ suggest: { exact: true } });
  expect(opened[0].suggest).toMatchObject({ tolerance: 1, exact: true });
});

it("`exit` ends a simulation well", async () => {
  const result = await evml.script("print hi\nexit\nprint no").simulate();
  expect(result.success).toBe(true);
  expect(result.error).toBeUndefined();
});

it("reports a script that fails", async () => {
  const result = await evml.script("nonsense-command").simulate();
  expect(result.success).toBe(false);
  expect(result.error).toContain("nonsense-command");
});

it("simulates off-chain effects before and after an explicit fork too", async () => {
  const result = await evml
    .script(`load sim
set $cid @ipfs("before")
sim:fork (
 print @ipfs("inside")
)
print @ipfs("after")`)
    .simulate();
  expect(result.error).toBeUndefined();
  expect(result.success).toBe(true);
});
