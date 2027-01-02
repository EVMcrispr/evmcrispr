import type {
  Action,
  BlockExpressionNode,
  CommandContext,
  ICommand,
  Module,
  Task,
} from "@evmcrispr/sdk";
import { defineCommand, defineModule } from "@evmcrispr/sdk";
import type { ActionReport, Entry } from "@evmcrispr/sdk/host";
import { boxListener } from "@evmcrispr/test-utils/evml";
import { custom } from "viem";
import { createEvml } from "../../../src/evml/tag";
import { Interpreter } from "../../../src/interpreter/Interpreter";

export const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
export const HASH = `0x${"ab".repeat(32)}` as const;
export const EXEC = `exec ${ACCOUNT} "nothing()"`;
export const MINED = { status: "success", blockNumber: 7n };

/** A transaction, told apart by its data. */
export const tx = (data: `0x${string}` = "0x01"): Action => ({
  to: ACCOUNT,
  data,
});

type Run = (
  context: CommandContext,
  module: Module,
  block?: BlockExpressionNode,
) => Promise<Task | Action[] | void>;

/** A chain where every transaction was mined, in block 9. */
const chain = custom({
  request: async ({ method, params }: { method: string; params?: any }) => {
    if (method === "eth_chainId") return "0x1";
    if (method === "eth_blockNumber") return "0x9";
    if (method === "eth_getTransactionReceipt")
      return {
        transactionHash: params[0],
        blockNumber: "0x9",
        blockHash: `0x${"cd".repeat(32)}`,
        transactionIndex: "0x0",
        from: ACCOUNT,
        to: ACCOUNT,
        cumulativeGasUsed: "0x1",
        gasUsed: "0x1",
        effectiveGasPrice: "0x1",
        contractAddress: null,
        logs: [],
        logsBloom: `0x${"00".repeat(256)}`,
        status: "0x1",
        type: "0x2",
      };
    throw new Error(`unexpected RPC call: ${method}`);
  },
});

/** Interprets its block as a simulation, as `sim:fork` does. */
const fork: Run = async ({ interpreters }, module, block) => {
  const end = module.context.simulationBoxes!();
  try {
    await interpreters.interpretNode(block!, {
      actionCallback: async () => ({ status: "success", blockNumber: 1n }),
      simulation: true,
    });
  } finally {
    await end("Simulation ended");
  }
};

/**
 * Runs `script` with the commands of `runs` in a module `stub` (and
 * `stub:fork`, a simulation). Sends are mined at once unless `send` says
 * otherwise.
 */
export function runTasks(
  runs: Record<string, Run>,
  script: string,
  {
    send = async () => MINED,
    signal,
    details,
  }: {
    /** `null` for a dry run. */
    send?: ((action: Action, report?: ActionReport) => Promise<unknown>) | null;
    signal?: AbortSignal;
    /** Say what each transaction does. */
    details?: boolean;
  } = {},
) {
  const command = (name: string, run: Run): ICommand<any, any> =>
    defineCommand({
      name,
      description: name,
      args: [{ name: "block", type: "block", optional: true }],
      run: (module, { block }, context) =>
        run(context as CommandContext, module, block),
    });
  const Stub = defineModule({
    name: "stub",
    commands: Object.fromEntries(
      Object.entries({ fork, ...runs }).map(([name, run]) => [
        name,
        {
          load: async () => ({ default: command(name, run) }),
          description: name,
        },
      ]),
    ),
  });
  const evml = createEvml({ account: ACCOUNT, transports: { 1: chain } });
  evml.use(Stub);

  const entries: Entry[] = [];
  const all: Entry[] = [];
  const lines: string[] = [];
  const sent: Action[] = [];
  const listen = boxListener((entry) => entries.push(entry));
  const interpreter = new Interpreter(evml.registry, {
    ...evml.config,
    details,
    onEntry: (entry) => {
      all.push(entry);
      listen(entry);
    },
    onLog: (line) => lines.push(line),
  });
  const done = interpreter.interpret(
    `load stub\n${script}`,
    send
      ? async (action, report) => {
          sent.push(action);
          return send(action, report);
        }
      : undefined,
    { signal },
  );
  return {
    done,
    /** What each box said, in order. */
    entries,
    /** Lines and busy lines too. */
    all,
    lines,
    sent,
    details: () => entries.map((entry) => entry.detail),
    last: (title?: string) =>
      entries.filter((e) => !title || e.title === title).at(-1),
    /** The entries without the ids of the run. */
    anonymous: () => entries.map(({ id: _, parent: __, ...entry }) => entry),
  };
}
