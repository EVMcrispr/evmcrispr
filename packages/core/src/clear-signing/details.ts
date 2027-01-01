import {
  type Action,
  decodeLocalCall,
  getEncodedCall,
  isBatchedAction,
  isTransactionAction,
  outsideText,
  type TransactionAction,
} from "@evmcrispr/sdk";
import {
  conditionalCallFields,
  fixedCallFields,
  hasRuntimeValue,
  isPlanRead,
  type SmartBatchPlan,
} from "@evmcrispr/sdk/onchain";
import {
  type AbiFunction,
  type AbiParameter,
  type Address,
  encodeFunctionData,
  formatEther,
  getAddress,
  type Hex,
  parseAbiItem,
  size,
  toFunctionSelector,
  toFunctionSignature,
} from "viem";
import { planOf } from "../plans";
import { AFTER, describeCall, descriptorOf } from "./describe";
import type { ClearSigningCopy, NameSource } from "./types";

/** What a transaction does, as a box shows it. */
export interface CallDetails {
  title: string;
  /** Who says so, when it is not its ABI. */
  detail?: string;
  fields: [name: string, value: string][];
}

/** A call that a transaction makes. */
export interface SentCall {
  chainId?: number;
  from?: Address;
  /** Without one it deploys a contract. `null`: known when it runs. */
  to?: Address | null;
  value?: bigint | null;
  data?: Hex;
  /** Only the selector is fixed. The rest of the calldata is built on chain. */
  selector?: Hex;
  /** The code of `to` runs as the account itself, with all it has. */
  delegate?: boolean;
  /** The function it was written with. */
  abi?: AbiFunction;
  /** Its arguments, when some are known only when it runs. */
  live?: readonly unknown[];
  /** When it is made, if the chain decides whether it is. */
  onlyIf?: string;
}

const LIVE = "a value known when it runs";
/** Longer than anybody reads. */
const LONGEST = 2_000;
/** Longest the details of a transaction may be waited for, as the titles. */
const DESCRIBE_TIMEOUT = 3_000;

const asFunction = (signature: string | undefined): AbiFunction | undefined => {
  if (!signature) return undefined;
  try {
    return parseAbiItem(`function ${signature}`) as AbiFunction;
  } catch {
    return undefined;
  }
};

/** The function a transaction was written with, when it is known. */
const functionOf = (action: TransactionAction): AbiFunction | undefined =>
  getEncodedCall(action)?.abi ?? asFunction(action.written);

/** The signature of a function with the names of its parameters. */
const written = ({ name, inputs }: AbiFunction): string => {
  const one = (input: AbiParameter): string => {
    const inner = (input as { components?: AbiParameter[] }).components;
    const type = inner
      ? `(${inner.map(one).join(", ")})${input.type.slice("tuple".length)}`
      : input.type;
    return input.name ? `${type} ${input.name}` : type;
  };
  return `${name}(${inputs.map(one).join(", ")})`;
};

/** The action with the signatures its transactions were written with, which
 *  are otherwise lost when it is copied to another thread. For review only:
 *  they are no part of what is sent. */
export function withSignatures<T extends Action>(action: T): T {
  if (isBatchedAction(action))
    return { ...action, actions: action.actions.map(withSignatures) };
  if (!isTransactionAction(action) || action.written) return action;
  const abi = getEncodedCall(action)?.abi;
  return abi ? { ...action, written: written(abi) } : action;
}

/** `outer`: what the batch it is in says for all its calls. */
const one = (
  action: TransactionAction,
  outer: { chainId?: number; from?: Address } = {},
): SentCall => ({
  chainId: outer.chainId ?? action.chainId,
  from: outer.from ?? action.from,
  to: action.to,
  value: action.value ?? 0n,
  data: action.data ?? "0x",
  ...(action.operation === 1 ? { delegate: true } : {}),
  abi: functionOf(action),
});

/** Every call that an action sends, in order. None for what is not sent. */
export function sentCalls(action: Action): SentCall[] {
  const plan = planOf(action);
  if (plan)
    return plan.steps.flatMap((step): SentCall[] => {
      const calls = stepCalls(step, plan);
      if (step.kind === "transaction" || !step.condition) return calls;
      const onlyIf = step.onlyIf ?? "if its condition holds";
      return calls.map((call) => ({ ...call, onlyIf }));
    });
  // A standalone assertion runs as eth_call. In a batch it is sent
  // atomically with the other calls, so it belongs in the review.
  if (isBatchedAction(action))
    return action.actions.map((inner) => one(inner, action));
  return isTransactionAction(action) && !action.readOnly ? [one(action)] : [];
}

/** The call of one step of a smart batch. */
function stepCalls(
  step: SmartBatchPlan["steps"][number],
  plan: SmartBatchPlan,
): SentCall[] {
  if (step.kind === "transaction")
    return [one(step.action, { chainId: plan.chainId, from: plan.account })];
  const { call } = step;
  const fixed = step.condition
    ? conditionalCallFields(step.execution, step.condition.operand?.param)
    : fixedCallFields(step.execution);
  if (fixed) {
    const { to, value, data, selector } = fixed;
    const sent = { chainId: plan.chainId, from: plan.account, to, value };
    const abi = call?.rawData ? undefined : call?.abi;
    if (data) return [{ ...sent, data, abi }];
    // A live input may have a useful typed description, but a stale
    // signature or fixed argument list cannot describe live bytes.
    if (!step.condition) {
      if (
        call &&
        abi &&
        toFunctionSelector(abi) === selector.toLowerCase() &&
        hasRuntimeValue(call.args)
      )
        return [{ ...sent, selector, abi, live: call.args }];
      return [{ ...sent, selector }];
    }
  }
  if (!call) return [];
  const sent = {
    chainId: plan.chainId,
    from: plan.account,
    to: isPlanRead(call.target) ? null : call.target,
    value: isPlanRead(call.value) ? null : call.value,
  };
  // The ABI on a raw call is a compiler placeholder. A selector alone
  // must never reach the registry as if it were the complete calldata.
  if (call.rawInput) return [{ ...sent, selector: call.rawData }];
  if (call.rawData) return [{ ...sent, data: call.rawData }];
  return [
    {
      ...sent,
      abi: call.abi,
      ...(hasRuntimeValue(call.args)
        ? { live: call.args }
        : { data: encoded(call.abi, call.args) }),
    },
  ];
}

const encoded = (abi: AbiFunction, args: readonly unknown[]) => {
  try {
    return encodeFunctionData({ abi: [abi], args: [...args] });
  } catch {
    return undefined;
  }
};

/** A value whole, in the notation of lists of the language. */
function text(param: AbiParameter, value: unknown): string {
  if (isPlanRead(value)) return LIVE;
  if (Array.isArray(value) && param.type.endsWith("]")) {
    const element = { ...param, type: param.type.replace(/\[\d*\]$/, "") };
    return `[${value.map((item) => text(element, item)).join(", ")}]`;
  }
  const { components } = param as { components?: readonly AbiParameter[] };
  if (components && typeof value === "object" && value !== null)
    return `[${components
      .map((inner, i) => {
        const item = Array.isArray(value)
          ? value[i]
          : (value as Record<string, unknown>)[inner.name ?? ""];
        return `${inner.name ? `${inner.name}: ` : ""}${text(inner, item)}`;
      })
      .join(", ")}]`;
  // A text of a call may be of anyone.
  return outsideText(String(value), LONGEST);
}

const cut = (data: Hex) =>
  data.length > LONGEST
    ? `${data.slice(0, LONGEST)}… (${size(data)} bytes)`
    : data;

/** Ether, in the currency of its chain. */
const ether = (value: bigint, call: SentCall, names: NameSource) =>
  `${formatEther(value)} ${(call.chainId !== undefined && names.native(call.chainId)?.symbol) || "of the chain's currency"}`;

/** What a call does by its ABI: the function it was written with, and what
 *  that function reads in the data that is sent. Nobody is asked anything. */
export function abiDetails(call: SentCall, names: NameSource): CallDetails {
  const { to, value, data, abi, live } = call;
  const sent: [string, string][] =
    value === null
      ? [["value", LIVE]]
      : value
        ? [["value", ether(value, call, names)]]
        : [];
  if (to === undefined)
    return {
      title: "Deploy a contract",
      fields: [...sent, ["creation code", `${size(data ?? "0x")} bytes`]],
    };
  const target = to === null ? "a contract known when it runs" : getAddress(to);
  const calls = call.delegate ? "Delegatecall of" : "Call";
  if (data === "0x" && call.delegate)
    return { title: `Delegatecall to ${target}, without data`, fields: sent };
  if (data === "0x")
    return {
      title: `Send ${value === null ? LIVE : ether(value ?? 0n, call, names)} to ${target}`,
      fields: [],
    };
  const read = abi && argumentsOf(abi, data, live);
  if (!read) {
    const selector = data?.slice(0, 10) ?? call.selector;
    if (selector)
      sent.push(["function", selector], ["data", data ? cut(data) : LIVE]);
    return {
      title: `${calls} a function that is not known on ${target}`,
      fields: sent,
    };
  }
  return {
    title: `${call.delegate ? "Delegatecall of " : ""}${toFunctionSignature(abi)} on ${target}`,
    fields: [
      ...sent,
      ...abi.inputs.map((input, i): [string, string] => [
        input.name || input.type,
        text(input, read.args[i]),
      ]),
      ...(read.after ? ([[AFTER, cut(read.after)]] as [string, string][]) : []),
    ],
  };
}

/** The arguments in the data, only if they are all that is in it. */
function argumentsOf(
  abi: AbiFunction,
  data: Hex | undefined,
  live: readonly unknown[] | undefined,
): { args: readonly unknown[]; after?: Hex } | undefined {
  if (live)
    return live.length === abi.inputs.length ? { args: live } : undefined;
  if (!data) return undefined;
  try {
    const { args } = decodeLocalCall([abi], data);
    const again = encodeFunctionData({ abi: [abi], args });
    if (!data.toLowerCase().startsWith(again.toLowerCase())) return undefined;
    return {
      args,
      ...(data.length > again.length
        ? { after: `0x${data.slice(again.length)}` as Hex }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/** What a call does by the registry of clear signing. Undefined when it is
 *  not there, or cannot be shown as it asks in time. */
export async function clearDetails(
  call: SentCall,
  copy: ClearSigningCopy,
  names: NameSource,
): Promise<CallDetails | undefined> {
  const { chainId, to, from, value, data } = call;
  if (chainId === undefined || !to || !data || value === null) return undefined;
  // What a contract does when it is called is not what its code does as us.
  if (call.delegate) return undefined;
  const descriptor = descriptorOf(copy, chainId, to);
  if (!descriptor) return undefined;
  const said = await inTime(() =>
    describeCall(descriptor, { chainId, to, from, value, data }, names),
  );
  if (!said) return undefined;
  // Whoever wrote the descriptor wrote these words.
  const clean = (words: string) => outsideText(words, LONGEST);
  const title = clean(said.sentence ?? said.intent);
  if (!title) return undefined;
  // What is sent with the call is always said, also when the descriptor
  // leaves it out or has a word for it.
  const sent = value ? ether(value, call, names) : undefined;
  const isSaid = said.fields.some((f) => f.sent && f.value === sent);
  return {
    title,
    detail: `Described by ${(said.owner && outsideText(said.owner, 64)) || "an author without a name"} in the clear signing registry`,
    fields: [
      ...(sent && !isSaid ? ([["value", sent]] as [string, string][]) : []),
      ...said.fields
        .filter((field) => !(said.sentence && field.said))
        .map(({ label, value }): [string, string] => [
          clean(label),
          clean(value),
        ]),
    ],
  };
}

/** What each call of an action does, in order: by the registry of clear
 *  signing if it describes it, and by its ABI if not. */
export async function actionDetails(
  action: Action,
  copy: () => Promise<ClearSigningCopy | undefined>,
  names: NameSource,
): Promise<CallDetails[]> {
  const calls = sentCalls(action);
  if (!calls.length) return [];
  const registry = await inTime(copy);
  return Promise.all(
    calls.map(async (call) => {
      const details =
        (registry && (await clearDetails(call, registry, names))) ??
        (await abiDetails(call, names));
      return call.onlyIf
        ? {
            ...details,
            fields: [...details.fields, ["Runs", `Only ${call.onlyIf}`]],
          }
        : details;
    }),
  );
}

async function inTime<T>(read: () => Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), DESCRIBE_TIMEOUT);
      }),
    ]);
  } catch {
    // Registry details are optional. A failed lookup still has the ABI.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
