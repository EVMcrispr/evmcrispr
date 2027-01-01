import { beforeEach, describe, expect, it } from "bun:test";
import "../../setup.js";

import {
  type Action,
  ErrorException,
  type Module,
  type SimulationSession,
  type Task,
} from "@evmcrispr/sdk";
import { eq, read, type StepValue } from "@evmcrispr/sdk/onchain";
import {
  type Address,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  parseAbi,
} from "viem";
import { ACCOUNT, runTasks } from "./tasks";

const abi = parseAbi([
  "function threshold() view returns (uint256)",
  "function isOn(address who) view returns (bool)",
]);
const at = (n: number): Address => `0x${n.toString(16).padStart(40, "0")}`;

/** A fork of one contract: a threshold, and who is enabled. */
function fork() {
  let on = new Set<string>();
  const state = {
    threshold: 3n,
    reads: [] as string[],
    writes: [] as string[],
    failing: undefined as string | undefined,
    enable: (who: string) => on.add(who.toLowerCase()),
    isOn: (who: string) => on.has(who.toLowerCase()),
    onWrite: () => {},
  };
  const client = createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        if (method !== "eth_call") throw new Error(`unexpected ${method}`);
        const { functionName, args } = decodeFunctionData({
          abi,
          data: params[0].data,
        });
        state.reads.push(functionName);
        return functionName === "threshold"
          ? encodeFunctionResult({ abi, functionName, result: state.threshold })
          : encodeFunctionResult({
              abi,
              functionName,
              result: state.isOn(args![0]),
            });
      },
    }),
  });
  const session = {
    mode: "revm",
    async attempt(run) {
      const before = new Set(on);
      try {
        return await run(async (action: Action) => {
          const who = "data" in action ? (action.data as string) : "";
          if (who === state.failing) throw new ErrorException("it said no");
          state.writes.push(who);
          state.enable(who);
          state.onWrite();
          return { status: "success" };
        });
      } catch (err) {
        on = before;
        throw err;
      }
    },
  } as Partial<SimulationSession> as SimulationSession;
  return { state, client, session };
}

const enable = (who: string): Action => ({ to: ACCOUNT, data: who as Address });

describe("What a task prepares on a fork", () => {
  let chain: ReturnType<typeof fork>;
  beforeEach(() => {
    chain = fork();
  });

  const run = async (
    prepare: (task: Task, module: Module) => Promise<unknown>,
    { live = false, signal }: { live?: boolean; signal?: AbortSignal } = {},
  ) => {
    let value: unknown;
    const ran = runTasks(
      {
        go: async ({ report }, module) => {
          if (!live) module.context.simulation = chain.session;
          module.context.setClient(chain.client as never);
          try {
            value = await prepare(report.task("Claim"), module);
          } finally {
            module.context.simulation = undefined;
          }
        },
      },
      "stub:go",
      { signal },
    );
    const error = await ran.done.then(
      () => undefined,
      (err: Error) => err.message,
    );
    return { ...ran, value, error };
  };

  const list = (task: Task, calls = { count: 0 }) =>
    task.compute([read(ACCOUNT, abi, "threshold")], (n: unknown) => {
      calls.count++;
      return Array.from({ length: Number(n) }, (_, i) => at(i + 1));
    });
  const enableAll = (task: Task, all: StepValue<Address[]>, max = 5) =>
    task.forEach(
      all,
      (who) =>
        task.when(eq(read(ACCOUNT, abi, "isOn", [who]), false), () =>
          task.onFork([who], enable),
        ),
      { max, name: (who) => `enable ${who}` },
    );

  it("declares without reading, and then enables only who is not", async () => {
    chain.state.enable(at(2));
    let declared = -1;
    const { value, error, details } = await run((task) =>
      task.prepare("prepare it", () => {
        const all = task.capture(list(task));
        enableAll(task, all);
        declared = chain.state.reads.length;
        return all;
      }),
    );
    expect(error).toBeUndefined();
    expect(declared).toBe(0);
    expect(chain.state.writes).toEqual([at(1), at(3)]);
    expect(value).toEqual([at(1), at(2), at(3)]);
    expect(details().some((d) => d?.includes("(3/3)"))).toBe(true);
  });

  it("works a value out once for its uses, and never in a branch not taken", async () => {
    const used = { count: 0 };
    const skipped = { count: 0 };
    await run((task) =>
      task.prepare("prepare it", () => {
        const all = list(task, used);
        const first = task.compute([all], (x: Address[]) => x[0]);
        const last = task.compute([all], (x: Address[]) => x[2]);
        task.onFork([first, last], (a: Address, b: Address) => [
          enable(a),
          enable(b),
        ]);
        task.when(false, () => {
          const never = list(task, skipped);
          task.onFork([never], () => []);
        });
      }),
    );
    expect(used.count).toBe(1);
    expect(skipped.count).toBe(0);
    expect(chain.state.writes).toEqual([at(1), at(3)]);
  });

  it("reads again after a write, and keeps only what was captured", async () => {
    const { value } = await run((task) =>
      task.prepare("prepare it", () => {
        const isOn = read(ACCOUNT, abi, "isOn", [at(1)]);
        const before = task.capture(isOn);
        task.onFork([], () => enable(at(1)));
        const after = task.capture(isOn);
        return task.compute([before, after, isOn], (...all) => all);
      }),
    );
    expect(value).toEqual([false, true, true]);
  });

  it("sees in a loop what it did before in it", async () => {
    await run((task) =>
      task.prepare("prepare it", () =>
        enableAll(
          task,
          task.compute([], () => [at(1), at(1)]),
        ),
      ),
    );
    expect(chain.state.writes).toEqual([at(1)]);
  });

  it("writes nothing for an empty list or one that is too long", async () => {
    for (const [count, message] of [
      [0n, undefined],
      [6n, "6 items, and 5 is the most"],
    ] as const) {
      chain.state.threshold = count;
      const { error } = await run((task) =>
        task.prepare("prepare it", () => enableAll(task, list(task))),
      );
      if (message) expect(error).toContain(message);
      else expect(error).toBeUndefined();
      expect(chain.state.writes).toEqual([]);
    }
  });

  it("names what failed, and undoes what was done before it", async () => {
    chain.state.failing = at(2);
    const { error, last } = await run((task) =>
      task.prepare("prepare it", () => enableAll(task, list(task))),
    );
    expect(error).toContain(`enable ${at(2)}: it said no`);
    expect(last()?.state).toBe("failed");
    expect(last()?.detail).toContain(at(2));
    expect(chain.state.isOn(at(1))).toBe(false);
  });

  it("undoes its writes when a calculation fails after them", async () => {
    const { error } = await run((task) =>
      task.prepare("prepare it", () => {
        task.onFork([], () => enable(at(1)));
        task.onFork(
          [
            task.compute([], () => {
              throw new ErrorException("no signature");
            }),
          ],
          () => [],
        );
      }),
    );
    expect(error).toContain("no signature");
    expect(chain.state.isOn(at(1))).toBe(false);
  });

  it("does nothing with a result that comes after a cancellation", async () => {
    const controller = new AbortController();
    await run(
      (task) =>
        task.prepare("prepare it", () => {
          const late = task.compute([], async () => {
            controller.abort();
            await new Promise((done) => setTimeout(done, 5));
            return at(1);
          });
          task.onFork([late], enable);
        }),
      { signal: controller.signal },
    );
    await new Promise((done) => setTimeout(done, 20));
    expect(chain.state.writes).toEqual([]);
  });

  it("refuses, before any write, what cannot be read where it is used", async () => {
    const inBranch = await run((task) =>
      task.prepare("prepare it", () => {
        task.onFork([], () => enable(at(1)));
        let inner!: StepValue<unknown>;
        task.when(true, () => {
          inner = task.capture(read(ACCOUNT, abi, "threshold"));
        });
        task.onFork([inner], () => []);
      }),
    );
    expect(inBranch.error).toContain("only inside the branch");
    const wrongType = await run((task) =>
      task.prepare("prepare it", () => {
        task.onFork([], () => enable(at(1)));
        task.capture(read(ACCOUNT, abi, "isOn", ["nobody"]));
      }),
    );
    expect(wrongType.error).toContain("isOn");
    expect(chain.state.writes).toEqual([]);
  });

  it("is for a simulation only, and its effects for a preparation", async () => {
    const live = await run((task) => task.prepare("prepare it", () => {}), {
      live: true,
    });
    expect(live.error).toContain("only a simulation");
    const outside = await run(async (task) => task.onFork([], () => []));
    expect(outside.error).toContain("inside what it prepares");
  });
});
