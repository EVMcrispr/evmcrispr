import { evml, Interpreter } from "@evmcrispr/core";
import {
  type Action,
  defineCommand,
  defineModule,
  passOn,
} from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  type AbiFunction,
  type Address,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  parseAbiItem,
  toFunctionSelector,
  toHex,
} from "viem";
import { getTransports } from "../client";
import { TEST_ACCOUNT_ADDRESS } from "../constants";

/** What a view answers, by its signature: a value, or a function of its
 *  arguments, called for each reading. A view given `undefined` reverts. */
export type Reads = Record<string, unknown | ((args: unknown[]) => unknown)>;

/** An `onEntry` listener that is given the boxes of a run: not its lines,
 *  nor what it is busy with. */
export const boxListener =
  (listen: (box: Entry) => void) =>
  (entry: Entry): void => {
    if (entry.permanent && (entry.detail || entry.state === "active"))
      listen(entry);
  };

/** What a box says, without the blocks its values come from: they are said
 *  while it waits for the wallet, and change with the test node. */
export const withoutBlocks = (detail?: string): string | undefined =>
  detail?.replace(/\n\nValues from [^\n]*/g, "");

/** How many of its steps, or of its amount, an entry has done. */
export const progressOf = ({
  amount,
  steps = [],
}: Entry): [number, number | undefined] =>
  amount
    ? [amount.done, amount.total]
    : [steps.filter((step) => step.state === "done").length, steps.length];

/**
 * Runs `script` with sends that are mined at once (their receipt holds
 * `logs`) and the views of `reads` answered by them, on any contract; any
 * other request goes to the test node. Returns what each box said, in order.
 */
export async function runBoxes(
  script: string,
  {
    chainId = 100,
    reads = {},
    logs = [],
    block = {},
    onDetail,
  }: {
    chainId?: number;
    reads?: Reads;
    logs?: { address: Address; topics: Hex[]; data?: Hex }[];
    /** The latest block: `timestamp` in Unix seconds (now, by default). */
    block?: { number?: bigint; timestamp?: () => number };
    onDetail?(detail: string): void;
  } = {},
): Promise<{
  entries: Entry[];
  last: Entry;
  details: string[];
  sent: Action[];
}> {
  const views = new Map(
    Object.entries(reads).map(([signature, answer]) => {
      const abi = parseAbiItem(`function ${signature}`) as AbiFunction;
      return [toFunctionSelector(abi), { abi, answer }] as const;
    }),
  );
  const transports = getTransports();
  const node = transports[chainId]({});
  const transport = custom(
    {
      async request({ method, params }: { method: string; params?: any }) {
        if (method === "eth_chainId") return toHex(chainId);
        if (method === "eth_getBlockByNumber") {
          const number = block.number ?? 50_000_000n;
          const asked = params[0] === "latest" ? number : BigInt(params[0]);
          const latest = block.timestamp?.() ?? Math.floor(Date.now() / 1000);
          return {
            number: toHex(asked),
            hash: toHex(asked, { size: 32 }),
            // Twelve seconds each.
            timestamp: toHex(BigInt(latest) - (number - asked) * 12n),
            transactions: [],
          };
        }
        const view =
          method === "eth_call" &&
          views.get(String(params[0].data).slice(0, 10) as Hex);
        // The node does not know the block made up above.
        if (!view)
          return node.request({
            method,
            params: params?.map((p: any) => (p?.blockHash ? "latest" : p)),
          } as any);
        const { args = [] } = decodeFunctionData({
          abi: [view.abi],
          data: params[0].data,
        });
        const result =
          typeof view.answer === "function"
            ? view.answer(args as unknown[])
            : view.answer;
        if (result === undefined) throw new Error("execution reverted");
        return encodeFunctionResult({ abi: [view.abi], result } as any);
      },
    },
    { retryCount: 0 },
  );
  const entries: Entry[] = [];
  const sent: Action[] = [];
  const interpreter = new Interpreter(evml.registry, {
    account: TEST_ACCOUNT_ADDRESS,
    transports: { ...transports, [chainId]: transport },
    onEntry: boxListener((box) => {
      entries.push(box);
      onDetail?.(box.detail ?? "");
    }),
  });
  interpreter.switchChainId(chainId);
  await interpreter.interpret(script, async (action: Action) => {
    sent.push(action);
    return {
      status: "success",
      blockNumber: 1n,
      transactionHash: `0x${"11".repeat(32)}`,
      logs: logs.map((log) => ({ data: "0x", ...log })),
    };
  });
  return {
    entries,
    last: entries.at(-1)!,
    details: [...new Set(entries.map((e) => e.detail ?? ""))],
    sent,
  };
}

/** What the box of a smart batch says of one command, given `$account!`,
 *  `$number!`, `$truth!` and `$hash!`, which only the chain knows. */
export async function saidWhenUnknown(
  module: string,
  command: string,
): Promise<string> {
  const read = "0x44fA8E6f47987339850636F88629646662444217::!";
  const { last } = await runBoxes(`load ${module}
batch !(
  set $account! ${read}{a()(address)}
  set $number! ${read}{n()(uint256)}
  set $truth! ${read}{b()(bool)}
  set $hash! ${read}{h()(bytes32)}
  ${module}:${command}
)`);
  return String(last.detail).split("\n\n")[1];
}

/** A pair of calls like Safe executions: the same contract reports a
 * distinct success or failure for each. The outer receipt always succeeds. */
const successTopic = toHex(10n, { size: 32 });
const failureTopic = toHex(11n, { size: 32 });
const checkedPair = defineCommand({
  name: "pair",
  description: "Two calls that report their outcomes in events",
  args: [],
  async run() {
    return passOn(
      [1n, 2n].map((id) => ({
        to: TEST_ACCOUNT_ADDRESS,
        data: toHex(id, { size: 4 }),
        receiptCheck: {
          address: TEST_ACCOUNT_ADDRESS,
          successTopic,
          failureTopic,
          eventIdentifier: toHex(id, { size: 32 }),
        },
      })),
    );
  },
});
export const receiptFixture = defineModule({
  name: "checked",
  commands: {
    pair: {
      load: async () => ({ default: checkedPair }),
      description: "Two checked calls",
    },
  },
});
export function pairLogs(
  failed?: bigint,
): { address: Address; topics: Hex[] }[] {
  return [1n, 2n].map((id) => ({
    address: TEST_ACCOUNT_ADDRESS,
    topics: [
      failed === id ? failureTopic : successTopic,
      toHex(id, { size: 32 }),
    ],
  }));
}
