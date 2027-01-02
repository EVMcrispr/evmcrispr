import type {
  Action,
  BatchedAction,
  Report,
  RpcAction,
  TerminalAction,
  TransactionAction,
  WalletAction,
} from "@evmcrispr/sdk";
import {
  checkLogOrigin,
  ExitSignal,
  extractRevertData,
  isCrossChainProxy,
  isForkAction,
  isTransactionAction,
  phrase,
  RevertError,
  registeredChain,
  resolveChain,
  synthesizeChain,
  truncateAddress,
  webLink,
} from "@evmcrispr/sdk";
import type {
  ActionHoldState,
  ActionReport,
  Entry,
  SmartBatchAction,
} from "@evmcrispr/sdk/host";
import {
  assertTransactionFields,
  type BatchCall,
  chainGateway,
  checkSubmittedReceipt,
  defaultTransport,
  delegatedBatch,
  gatewayEstimateFailure,
  isTxHash,
  quoteThroughGateway,
  revertShowsCrossChain,
  tracesCrossChainProxy,
  transportUrl,
  waitForSubmittedTransaction,
  walletBatchCalls,
} from "@evmcrispr/sdk/host";
import { checkReadOnlyAssertion } from "@evmcrispr/sdk/onchain";
import {
  checkSmartAccountReceipt,
  prepareSmartAccountSimulation,
  prepareSmartAccountTransaction,
} from "@evmcrispr/sdk/onchain/compiler";
import type {
  Address,
  Hash,
  Hex,
  PublicClient,
  Transport,
  WalletClient,
} from "viem";
import { mainnet } from "viem/chains";

import { classifyError } from "../interpreter/classify";
import { Interpreter } from "../interpreter/Interpreter";
import {
  blockOf,
  checkReceiptOutcome,
  receiptHashes,
  receiptStatus,
} from "../interpreter/outcomes";
import { parseScript } from "../parsers/script";
import { collectScriptUsage } from "../scriptUsage";
import {
  clientForChain,
  collectPreparedSwitchTargets,
  switchArgForChainId,
} from "../scriptWalk";
import type { ModuleRegistry } from "./registry";
import type { EvmlConfig } from "./types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Runs the interpretation half of `executeScript`, feeding each resolved
 * action to `dispatch` and awaiting its result. The default runner uses a
 * local `Interpreter`; a worker-backed runner can interpret elsewhere and
 * proxy actions/logs across, as long as it honors the same contract.
 */
export type InterpretRunner = (
  source: string,
  dispatch: (action: Action, report?: ActionReport) => Promise<unknown>,
  hooks: {
    /** Sender account resolved from the config or wallet. */
    account?: Address;
    /** Feed what the run says to the config's listeners. */
    onEntry(entry: Entry): void;
    /** Feed printed text to the configured output stream. */
    onOutput(message: string): void;
    /** Feed line progress to the config's line listener. */
    onLine(line: number | null): void;
    signal?: AbortSignal;
  },
) => Promise<void>;

export interface ExecuteOptions {
  /** Client used for calls and receipts on its own chain (the starting
   *  chain if it declares none). Other chains use the config's transports. */
  publicClient?: PublicClient;
  signal?: AbortSignal;
  /** Advanced: replace the local interpretation step (e.g. run it in a
   *  Web Worker). Action handling stays on the caller's side. */
  interpretRunner?: InterpretRunner;
  /** Use a maximum gas limit when the action doesn't specify one. */
  maximizeGasLimit?: boolean;
  /** Align the wallet with the chains the script switches to before
   *  interpreting (default true). */
  prepareChains?: boolean;
  /** Wraps each change of chain that alignment asks of the wallet, for a
   *  host that can hold a wallet request and ask again (`align` may be
   *  called more than once). Default: the change is asked once. */
  prepareChain?: PrepareChain;
  /** Per-action-type overrides. `ctx.next(action)` delegates back to the
   *  built-in behavior — e.g. a Safe batch handler can fall through for
   *  the non-Safe case. */
  handlers?: Partial<ActionHandlers>;
}

/** One change of chain asked of the wallet before interpreting. */
export type PrepareChain = (
  chainId: number,
  align: () => Promise<void>,
) => Promise<void>;

export interface ActionHandlerCtx {
  walletClient: WalletClient;
  /** Defaults to the chain of the action being handled. */
  getPublicClient(chainId?: number): PublicClient;
  /** Where a handler says what the user should know of what it sends. */
  report: Pick<Report, "note" | "warn">;
  signal?: AbortSignal;
  /** Host-configured transports, keyed by chain id. */
  transports?: Record<number, Transport>;
  /** The host sent the action; the interpreter shows the hash on the
   *  action's transaction box. */
  onSent?(hash: Hash): void;
  /** The host is holding the action (see `ActionReport.status`): tells
   *  the interpreter where it stands, for the action's box. */
  onStatus?(state: ActionHoldState): void;
  /** Delegate to the built-in handler for this action. */
  next(action: Action): Promise<unknown>;
}

export type ActionHandlers = {
  smartBatch(action: SmartBatchAction, ctx: ActionHandlerCtx): Promise<unknown>;
  transaction(
    action: TransactionAction,
    ctx: ActionHandlerCtx,
  ): Promise<unknown>;
  batched(action: BatchedAction, ctx: ActionHandlerCtx): Promise<unknown>;
  wallet(action: WalletAction, ctx: ActionHandlerCtx): Promise<unknown>;
  rpc(action: RpcAction, ctx: ActionHandlerCtx): Promise<unknown>;
  terminal(action: TerminalAction, ctx: ActionHandlerCtx): Promise<unknown>;
};

export interface ExecutionResult {
  executed: { action: Action; result?: unknown }[];
  /** True when the script stopped via the `exit` command — a clean stop,
   *  not an error. */
  exited: boolean;
  logs: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Above a signed 32-bit delay, hosts can fire setTimeout immediately. */
async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms < 0 || !Number.isSafeInteger(Math.ceil(ms)))
    throw new Error("Invalid wait duration in milliseconds");
  const maxDelay = 2_147_483_647;
  for (let left = Math.ceil(ms); left > 0; left -= maxDelay)
    await sleepInterval(Math.min(left, maxDelay), signal);
}

function sleepInterval(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Execution cancelled"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Execution cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Any await between dispatch and a wallet request can outlive the run. */
function checkRunning(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("Execution cancelled");
}

export async function switchOrAddChain(
  walletClient: WalletClient,
  chainId: number,
  transports?: Record<number, Transport>,
  signal?: AbortSignal,
): Promise<void> {
  checkRunning(signal);
  const currentChainId = await walletClient.getChainId();
  checkRunning(signal);
  if (currentChainId === chainId) return;

  try {
    await walletClient.switchChain({ id: chainId });
  } catch (_e) {
    checkRunning(signal);
    if (classifyError(_e).kind === "rejected") throw _e;
    const newChain = resolveChain(
      chainId,
      transports?.[chainId] ?? defaultTransport(chainId),
    );
    if (newChain) {
      try {
        await walletClient.addChain({ chain: newChain });
        checkRunning(signal);
        await walletClient.switchChain({ id: chainId });
      } catch (addError) {
        checkRunning(signal);
        console.error("Failed to add or switch chain:", addError);
        throw new Error(
          `Failed to switch to chain ${chainId}. Please add it manually.`,
          { cause: addError },
        );
      }
    } else {
      throw new Error(`Chain with id ${chainId} not configured.`, {
        cause: _e,
      });
    }
  }
}

function uniqueInOrder(values: number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/**
 * Walk every command in the script and align the wallet to the chains
 * the script will need: switch through each `switch` target in order and
 * end on the script's start chain. Surfaces a single actionable error
 * when the wallet can't reach a required chain (Safe pinned to one
 * chain, restricted WalletConnect peer, ...).
 */
export async function prepareChainsForScript(
  walletClient: WalletClient,
  script: string,
  transports?: Record<number, Transport>,
  prepareChain: PrepareChain = (_chainId, align) => align(),
  {
    chainId,
    signal,
  }: Pick<EvmlConfig, "chainId"> & { signal?: AbortSignal } = {},
): Promise<void> {
  checkRunning(signal);
  let ast;
  try {
    ast = parseScript(script).ast;
  } catch {
    return;
  }

  const firstTopLevel = ast.body[0];
  const allCommands = ast.getAllCommandsUntilLine(Number.POSITIVE_INFINITY);

  const { orderedSwitchChainIds, leadingSwitchChainId } =
    collectPreparedSwitchTargets(allCommands, firstTopLevel);
  const switchChainIds = uniqueInOrder(orderedSwitchChainIds);

  const firstSwitchChainId = leadingSwitchChainId;
  const startChain = firstSwitchChainId ?? chainId ?? mainnet.id;

  const uniqueChains = uniqueInOrder([startChain, ...switchChainIds]);

  let walletChainId = await walletClient.getChainId();

  const ensure = async (chain: number): Promise<void> => {
    checkRunning(signal);
    if (chain === walletChainId) return;
    try {
      await prepareChain(chain, () =>
        switchOrAddChain(walletClient, chain, transports, signal),
      );
      walletChainId = chain;
    } catch (cause) {
      checkRunning(signal);
      // The cause is kept so a host can tell a refusal in the wallet from
      // a wallet that cannot reach the chain; the message is the same.
      const walletSwitchArg = switchArgForChainId(walletChainId);
      if (uniqueChains.length === 1 && firstSwitchChainId === undefined) {
        throw new Error(
          `The script should start with \`switch ${walletSwitchArg}\`.`,
          { cause },
        );
      }
      if (uniqueChains.length > 1) {
        throw new Error(`Wallet only supports ${walletSwitchArg}.`, { cause });
      }
      // uniqueChains.length === 1 && firstSwitchChainId !== undefined:
      // script explicitly targets a single chain the wallet can't reach.
      throw new Error(
        `Wallet only supports ${walletSwitchArg}, but the script targets ${switchArgForChainId(chain)}.`,
        { cause },
      );
    }
  };

  for (const chain of switchChainIds) {
    await ensure(chain);
  }

  await ensure(startChain);
}

// ---------------------------------------------------------------------------
// Transaction observation (foreign-signer transactions)
// ---------------------------------------------------------------------------

export interface ObserveTransactionParams {
  to: Address;
  data?: `0x${string}`;
  /** Match an exact amount or nonce when supplied. */
  value?: bigint;
  nonce?: number;
  from: Address;
  publicClient: PublicClient;
  onStatusUpdate?: (message: string) => void;
  signal?: AbortSignal;
  /** Polling interval in milliseconds (default: 3000) */
  pollingInterval?: number;
  /** Number of past blocks to check on start (default: 10) */
  lookbackBlocks?: number;
}

export interface ObserveTransactionResult {
  hash: Hash;
  blockNumber: bigint;
}

interface ObservedTransaction extends ObserveTransactionResult {
  blockHash?: Hash;
  transactionIndex?: number;
}

/**
 * Observe the chain for a matching transaction from another signer:
 * check recent blocks first, then poll new blocks until found or aborted.
 */
export async function observeTransaction(
  params: ObserveTransactionParams,
): Promise<ObserveTransactionResult> {
  const { hash, blockNumber } = await observeMatchingTransaction(params);
  return { hash, blockNumber };
}

async function observeMatchingTransaction(
  params: ObserveTransactionParams,
  used?: Set<string>,
): Promise<ObservedTransaction> {
  const { signal } = params;
  if (!signal) return pollTransactions(params, used);
  if (signal.aborted) throw new Error("Observation cancelled");
  // The client's RPC methods may not take a signal. Stop waiting at once
  // and let the poll notice the cancellation when its last read returns.
  let cancel: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("Observation cancelled"));
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([cancelled, pollTransactions(params, used)]);
  } finally {
    signal.removeEventListener("abort", cancel!);
  }
}

async function pollTransactions(
  params: ObserveTransactionParams,
  used?: Set<string>,
): Promise<ObservedTransaction> {
  const {
    to,
    data,
    from,
    value,
    nonce,
    publicClient,
    onStatusUpdate,
    signal,
    pollingInterval = 3000,
    lookbackBlocks = 10,
  } = params;
  if (!Number.isSafeInteger(lookbackBlocks) || lookbackBlocks < 0)
    throw new Error("Invalid observation lookback");
  const checkActive = () => {
    if (signal?.aborted) throw new Error("Observation cancelled");
  };
  checkActive();
  const formattedFrom = truncateAddress(from);
  onStatusUpdate?.(
    `:waiting: Waiting for ${formattedFrom} to execute transaction...`,
  );

  const lookback = BigInt(lookbackBlocks);
  let head = await publicClient.getBlockNumber();
  let next = head > lookback ? head - lookback : 0n;
  // A slow RPC must not start overlapping polls or confirm a cancelled run.
  // Retry unavailable blocks while they remain in the lookback window.
  while (true) {
    checkActive();
    let retry: bigint | undefined;
    for (let blockNumber = next; blockNumber <= head; blockNumber++) {
      checkActive();
      const block = await publicClient
        .getBlock({
          blockNumber,
          includeTransactions: true,
        })
        .catch(() => undefined);
      checkActive();
      if (!block || (block.number != null && block.number !== blockNumber)) {
        if (blockNumber + lookback >= head) retry ??= blockNumber;
        continue;
      }
      for (const tx of block.transactions) {
        if (
          typeof tx === "string" ||
          !isTxHash(tx.hash) ||
          tx.blockNumber !== blockNumber ||
          (block.hash != null &&
            tx.blockHash != null &&
            block.hash.toLowerCase() !== tx.blockHash.toLowerCase()) ||
          tx.from.toLowerCase() !== from.toLowerCase() ||
          tx.to?.toLowerCase() !== to.toLowerCase() ||
          tx.input.toLowerCase() !== (data ?? "0x").toLowerCase() ||
          (value !== undefined && tx.value !== value) ||
          (nonce !== undefined && tx.nonce !== nonce) ||
          used?.has(tx.hash.toLowerCase())
        )
          continue;
        used?.add(tx.hash.toLowerCase());
        onStatusUpdate?.(
          `:success: Transaction from ${formattedFrom} confirmed in block ${blockNumber}`,
        );
        return {
          hash: tx.hash,
          blockNumber,
          blockHash: block.hash ?? tx.blockHash,
          transactionIndex: tx.transactionIndex,
        };
      }
    }
    if (next <= head) next = retry ?? head + 1n;
    await sleep(Math.max(pollingInterval, 1), signal);
    checkActive();
    head = await publicClient.getBlockNumber().catch(() => head);
  }
}

// ---------------------------------------------------------------------------
// Built-in action handlers
// ---------------------------------------------------------------------------

export interface ExecutorEnv {
  account: Address | undefined;
  maximizeGasLimit: boolean;
  /** The gateway that prices this run's transactions on a chain (see
   *  `ChainDef.gateway`). `executeScript` grants a chain's gateway only to
   *  a script that loads the module declaring it; without this, none is
   *  asked: a gateway sees every transaction it is asked to price. */
  gatewayFor?: (chainId: number) => string | undefined;
}

/** EIP-5792's code for a batch the wallet will not take: too many calls. */
const BUNDLE_TOO_LARGE = 5740;

/**
 * The error to show when the wallet refused a batch for its size, or
 * undefined when `err` is something else. MetaMask says how many calls it
 * takes (`Batch size cannot exceed 10. got: 14`, a limit it sets remotely),
 * so that number is read, never assumed; other wallets only give the code.
 */
function batchTooLarge(err: unknown, calls: number): Error | undefined {
  let refused = false;
  let limit: number | undefined;
  for (let e: unknown = err, depth = 0; e && depth < 10; depth++) {
    const { code, message, details, cause } = e as {
      code?: unknown;
      message?: unknown;
      details?: unknown;
      cause?: unknown;
    };
    if (code === BUNDLE_TOO_LARGE) refused = true;
    for (const text of [message, details]) {
      const match =
        typeof text === "string" && /Batch size cannot exceed (\d+)/.exec(text);
      if (match) limit = Number(match[1]);
    }
    e = cause;
  }
  if (!refused) return undefined;
  const keepAtomic =
    "or run it through a Safe (safe:execute) to keep it in one transaction.";
  return new Error(
    limit !== undefined
      ? `MetaMask takes at most ${limit} calls in one batch, and this batch has ${calls}. Split it into batches of up to ${limit} calls, ${keepAtomic}`
      : `Your wallet refused this batch of ${calls} calls as too large. Split it into smaller batches, ${keepAtomic}`,
  );
}

/** What wallets answer for a batch they cannot send at all (no EIP-5792,
 *  or no atomic batch): viem's names and codes, and the words of the
 *  wallets viem itself falls back for. */
const NO_BATCH_NAMES = new Set([
  "MethodNotFoundRpcError",
  "MethodNotSupportedRpcError",
  "UnsupportedProviderMethodError",
  "AtomicityNotSupportedError",
]);
/** Method not found, method not supported, unsupported method, atomicity
 *  not supported. */
const NO_BATCH_CODES = new Set([-32601, -32004, 4200, 5760]);
const NO_BATCH_WORDS = [
  "does not exist / is not available",
  "missing or invalid. request()",
  "did not match any variant of untagged enum",
  "account upgraded to unsupported contract",
  "eip-7702 not supported",
  "unsupported wc_ method",
];

/** Whether the wallet refused a batch because it cannot send one, not
 *  because of the batch or its user. */
function walletCannotBatch(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 10; depth++) {
    const { name, code, details, message, cause } = e as {
      name?: unknown;
      code?: unknown;
      details?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (typeof name === "string" && NO_BATCH_NAMES.has(name)) return true;
    if (typeof code === "number" && NO_BATCH_CODES.has(code)) return true;
    for (const text of [details, message])
      if (
        typeof text === "string" &&
        NO_BATCH_WORDS.some((words) => text.toLowerCase().includes(words))
      )
        return true;
    e = cause;
  }
  return false;
}

/**
 * Sends a batch the wallet cannot take as one transaction from the
 * account to itself, run by the contract it delegates to with EIP-7702:
 * what a wallet with EIP-5792 does for an account it has upgraded. Only
 * for the run's own account, and only through a delegate that says it
 * runs batches; otherwise the wallet's refusal stands, with what to do.
 */
async function sendThroughDelegation(
  action: BatchedAction,
  calls: BatchCall[],
  refusal: unknown,
  ctx: ActionHandlerCtx,
  env: ExecutorEnv,
) {
  const { from, chainId } = action;
  const wallet = ctx.walletClient.account?.address ?? env.account;
  if (!wallet || wallet.toLowerCase() !== from.toLowerCase()) throw refusal;
  const client = ctx.getPublicClient(chainId);
  const batch = await delegatedBatch(client, from, calls);
  if (!batch)
    throw new Error(
      `Your wallet cannot send a batch of calls, and ${truncateAddress(from)} has no EIP-7702 delegation that runs one. Send the calls as their own transactions, or run them through a Safe (safe:execute) to keep them in one transaction.`,
      { cause: refusal },
    );
  checkRunning(ctx.signal);
  const hash = await ctx.walletClient.sendTransaction({
    account: ctx.walletClient.account ?? from,
    chain: chainFor(chainId, ctx),
    to: from,
    data: batch.data,
    ...(env.maximizeGasLimit ? { gas: 16_777_216n } : {}),
  });
  reportSubmission(ctx, hash);
  const receipt = await waitForSubmittedTransaction(client, hash, ctx.onSent);
  if (receipt.status === "reverted")
    throw new RevertError(
      `Transaction batch reverted on-chain: ${receipt.transactionHash}`,
      undefined,
      receipt.blockNumber,
    );
  checkReceiptOutcome(action, receipt);
  return receipt;
}

function reportSubmission(ctx: ActionHandlerCtx, hash: Hash) {
  if (!isTxHash(hash))
    throw new Error(
      "Missing or invalid transaction hash. Check the wallet before retrying.",
    );
  ctx.onSent?.(hash);
}

/** Never replace a reviewed sender with the wallet's currently selected account. */
function checkWalletSender(ctx: ActionHandlerCtx, sender: Address | undefined) {
  const selected = ctx.walletClient.account?.address;
  if (sender && selected && sender.toLowerCase() !== selected.toLowerCase())
    throw new Error(
      `The wallet account ${selected} does not match the transaction sender ${sender}`,
    );
}

function chainFor(chainId: number, ctx: ActionHandlerCtx) {
  // A host may supply a public client for an unregistered chain. The
  // wallet still needs its ID to check a send and to encode sendCalls.
  if (!Number.isSafeInteger(chainId) || chainId <= 0)
    throw new Error("Invalid transaction chain ID");
  return (
    resolveChain(
      chainId,
      ctx.transports?.[chainId] ?? defaultTransport(chainId),
    ) ?? synthesizeChain(chainId)
  );
}

/** Gas used when the endpoint can't estimate a transaction routed through
 *  `rpcUrl` — cross-chain ingresses simulate the call on the far side, so
 *  the sending chain's `eth_estimateGas` often has nothing to say. */
const ROUTED_TX_FALLBACK_GAS = 1_000_000n;

/**
 * Submit a transaction through an endpoint other than the wallet's own RPC.
 * Only a local signing key can be steered that way: the request is prepared
 * against the chain, signed here and posted raw to `rpcUrl`. An injected
 * wallet sends through whatever RPC it is configured with — the user must
 * point it at `rpcUrl` themselves, so say so.
 */
const ENDPOINT_CATCH_UP_MS = 30_000;

/** Block the endpoint's view of the chain until it is at least as fresh as
 *  the chain client's head (bounded; a lagging endpoint just proceeds). */
async function waitForEndpointHead(
  rpcUrl: string,
  chainId: number,
  ctx: ActionHandlerCtx,
): Promise<void> {
  let head: bigint;
  try {
    head = await ctx.getPublicClient(chainId).getBlockNumber();
  } catch {
    return;
  }
  const deadline = Date.now() + ENDPOINT_CATCH_UP_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_blockNumber",
          params: [],
        }),
        signal: ctx.signal,
      });
      const json = (await res.json()) as { result?: string };
      if (json.result && BigInt(json.result) >= head) return;
    } catch {
      return; // the endpoint doesn't answer reads — nothing to wait for
    }
    await sleep(1_000, ctx.signal);
  }
}

async function sendThrough(
  rpcUrl: string,
  chainId: number,
  request: Parameters<WalletClient["sendTransaction"]>[0],
  ctx: ActionHandlerCtx,
): Promise<Hash> {
  const account = ctx.walletClient.account;
  if (account?.type !== "local") {
    ctx.report.warn(
      phrase(
        "This transaction must reach $rpcUrl — make sure the wallet's RPC for this network points there",
        { rpcUrl: webLink(rpcUrl) },
      ),
    );
    checkRunning(ctx.signal);
    return ctx.walletClient.sendTransaction(request);
  }

  // An ingress keeps its own view of the chain, which can trail the RPC
  // the previous transaction was confirmed on by a block: a call that
  // depends on that transaction (a proxy created moments ago) would be
  // rejected. Let the endpoint catch up with the chain head first.
  await waitForEndpointHead(rpcUrl, chainId, ctx);
  checkRunning(ctx.signal);

  let prepared: any;
  try {
    prepared = await ctx.walletClient.prepareTransactionRequest(request as any);
  } catch (err) {
    checkRunning(ctx.signal);
    if (request.gas !== undefined) throw err;
    prepared = await ctx.walletClient.prepareTransactionRequest({
      ...request,
      gas: ROUTED_TX_FALLBACK_GAS,
    } as any);
  }
  checkRunning(ctx.signal);
  const raw = await ctx.walletClient.signTransaction(prepared);
  checkRunning(ctx.signal);
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_sendRawTransaction",
      params: [raw],
    }),
    signal: ctx.signal,
  });
  const json = (await response.json()) as {
    result?: Hash;
    error?: { message?: string };
  };
  if (json.error || !json.result) {
    throw new Error(
      `${rpcUrl} rejected the transaction: ${json.error?.message ?? "no result"}`,
    );
  }
  return json.result;
}

/**
 * Price a transaction on a chain with a gateway (`ChainDef.gateway`, an
 * EEZ composer) just before it is signed, so whatever signs it (a local
 * key, a browser wallet, a Safe owner sending `execTransaction`) offers the
 * fees the gateway admits. Only a transaction the gateway quotes (one that
 * crosses chains) is touched, and only when the action set no fees itself.
 *
 * Returns the endpoint the transaction must reach when that is not the
 * chain's own RPC (a cross-chain transaction composes only through the
 * gateway, see `sendThrough`), or why the gateway would not price it.
 */
async function priceThroughGateway(
  action: TransactionAction,
  chainId: number,
  request: {
    to?: Address | null;
    data?: Hex;
    value?: bigint;
    gas?: bigint;
    maxFeePerGas?: bigint;
    maxPriorityFeePerGas?: bigint;
  },
  ctx: ActionHandlerCtx,
  env: ExecutorEnv,
): Promise<{
  rpcUrl?: string;
  refused?: string;
  temporary?: boolean;
  gateway?: string;
  from?: Address;
}> {
  const gateway = env.gatewayFor?.(chainId);
  if (
    !gateway ||
    !request.to ||
    request.maxFeePerGas !== undefined ||
    request.maxPriorityFeePerGas !== undefined
  )
    return {};
  const from = ctx.walletClient.account?.address ?? action.from ?? env.account;
  if (!from) return {};
  // A gateway that is not the chain's own RPC is a third party: it sees a
  // transaction before it is broadcast only when the transaction needs it,
  // because a command marked it so, because the chain's registry says its
  // target is a cross-chain proxy, because simulating it on the chain's own
  // RPC (which sees it anyway) hits the gate a composed block opens, or
  // because tracing it there finds a call to a proxy deeper in.
  if (
    registeredChain(chainId)?.rpcUrl !== gateway &&
    !action.crossChain &&
    !(await isCrossChainProxy(
      chainId,
      request.to,
      ctx.getPublicClient(chainId),
    )) &&
    !(await simulatesCrossChain(chainId, from, request, ctx)) &&
    !(await tracesCrossChain(chainId, from, request, ctx, env))
  )
    return {};
  const quote = await quoteThroughGateway(
    gateway,
    chainId,
    {
      from,
      to: request.to,
      data: request.data,
      value: request.value,
      gas: request.gas,
    },
    ctx.signal,
  );
  if (!quote) return {};
  const own =
    transportUrl(ctx.transports?.[chainId]) ?? registeredChain(chainId)?.rpcUrl;
  const through = own === gateway ? {} : { rpcUrl: gateway };
  // Refused, it still goes to the gateway: a cross-chain transaction the
  // chain's own RPC took would be mined and revert, at the sender's cost;
  // the gateway refuses it before anything is mined.
  if ("refused" in quote)
    return {
      ...through,
      refused: quote.refused,
      temporary: quote.temporary,
      gateway,
      from,
    };
  request.gas ??= quote.gas;
  request.maxFeePerGas = quote.maxFeePerGas;
  request.maxPriorityFeePerGas = quote.maxPriorityFeePerGas;
  return through;
}

/** Why a gateway refused a transaction it would not price. Its own gas
 *  estimate composes the transaction and names what keeps it from
 *  composing; without one, a quote that was only unavailable may work on
 *  a second try. */
async function refusalReason(
  priced: {
    refused?: string;
    temporary?: boolean;
    gateway?: string;
    from?: Address;
  },
  request: { to?: Address | null; data?: Hex; value?: bigint },
  ctx: ActionHandlerCtx,
): Promise<string> {
  const why =
    priced.gateway && priced.from && request.to
      ? await gatewayEstimateFailure(
          priced.gateway,
          {
            from: priced.from,
            to: request.to,
            data: request.data,
            value: request.value,
          },
          ctx.signal,
        )
      : undefined;
  if (why) return `${why}: the gateway cannot compose this transaction`;
  if (priced.temporary)
    return `${priced.refused}: the gateway could not price this cross-chain transaction just now; try again`;
  return `${priced.refused}: the gateway could not price this cross-chain transaction, which usually means it would fail once composed`;
}

/** Simulate a transaction on the chain's own RPC and tell whether it
 *  reverts with one of the gate errors its gateway's module declared. */
async function simulatesCrossChain(
  chainId: number,
  from: Address,
  request: { to?: Address | null; data?: Hex; value?: bigint },
  ctx: ActionHandlerCtx,
): Promise<boolean> {
  if (!request.to) return false;
  try {
    await ctx.getPublicClient(chainId).call({
      account: from,
      to: request.to,
      data: request.data,
      value: request.value,
    });
    return false;
  } catch (err) {
    return revertShowsCrossChain(chainId, extractRevertData(err));
  }
}

/** Chains whose RPC offered no tracing, per run: not asked again. */
const UNTRACEABLE = new WeakMap<ExecutorEnv, Set<number>>();

/** Trace a transaction on the chain's own RPC and tell whether it calls a
 *  cross-chain proxy anywhere (see `tracesCrossChainProxy`). An RPC that
 *  cannot trace leaves the transaction as the other checks found it. */
async function tracesCrossChain(
  chainId: number,
  from: Address,
  request: { to?: Address | null; data?: Hex; value?: bigint },
  ctx: ActionHandlerCtx,
  env: ExecutorEnv,
): Promise<boolean> {
  if (!request.to) return false;
  let untraceable = UNTRACEABLE.get(env);
  if (!untraceable) UNTRACEABLE.set(env, (untraceable = new Set()));
  if (untraceable.has(chainId)) return false;
  const found = await tracesCrossChainProxy(
    chainId,
    ctx.getPublicClient(chainId),
    { from, to: request.to, data: request.data, value: request.value },
  );
  if (found === "untraceable") {
    untraceable.add(chainId);
    return false;
  }
  return found;
}

/** What a smart batch submits, marked when the batch crosses chains: a
 *  single transaction is then priced by its gateway, and a wallet batch (a
 *  mixed smart batch) refused, as it cannot carry the settlement fee. */
export function smartSubmission(
  tx: TransactionAction | BatchedAction,
  crossChain: boolean,
): TransactionAction | BatchedAction {
  if (!crossChain) return tx;
  return "type" in tx
    ? { ...tx, actions: tx.actions.map((a) => ({ ...a, crossChain: true })) }
    : { ...tx, crossChain: true };
}

export function makeDefaultHandlers(env: ExecutorEnv): ActionHandlers {
  // One observer per chain and run. Two identical script lines require
  // two distinct transactions, even if both are already in the same block.
  const observedHashes = new WeakMap<PublicClient, Set<string>>();
  return {
    async smartBatch(action, ctx) {
      if (
        action.chainId !== action.plan.chainId ||
        action.from.toLowerCase() !== action.plan.account.toLowerCase()
      )
        throw new Error("smart-batch action does not match its plan");
      const chain = chainFor(action.chainId, ctx);
      await switchOrAddChain(
        ctx.walletClient,
        chain.id,
        ctx.transports,
        ctx.signal,
      );
      const addresses = await ctx.walletClient.getAddresses();
      const selected = ctx.walletClient.account?.address ?? addresses[0];
      if (
        selected?.toLowerCase() !== action.from.toLowerCase() ||
        addresses[0]?.toLowerCase() !== action.from.toLowerCase()
      )
        throw new Error(
          "connect the smart-account address itself, not its owner wallet",
        );
      if ((await ctx.walletClient.getChainId()) !== action.chainId)
        throw new Error("wallet chain does not match the smart batch");
      const client = ctx.getPublicClient(action.chainId);
      const tx = await prepareSmartAccountTransaction(client, action.plan);
      const simulation = await prepareSmartAccountSimulation(
        client,
        action.plan,
      );
      // A batch that crosses chains only runs inside the block its
      // gateway composes: an `eth_call` of it always fails, and the
      // gateway composes it to price it, refusing it with its reason.
      if (!action.plan.crossChain)
        await client.call({
          account: simulation.from,
          to: simulation.to,
          data: simulation.data,
          value: simulation.value,
        });
      checkRunning(ctx.signal);
      const result = await ctx.next(
        smartSubmission(tx, !!action.plan.crossChain),
      );
      if (result && typeof result === "object")
        checkSmartAccountReceipt(action.plan, simulation.from!, result);
      checkReceiptOutcome(action, result);
      return result;
    },
    async transaction(action, ctx) {
      if (action.plannedCall)
        throw new Error("uncompiled runtime call; use a smart batch");
      if (action.operation === 1)
        throw new Error("delegatecall requires an explicit account adapter");
      assertTransactionFields(action);
      const publicClient = ctx.getPublicClient(action.chainId);

      if (action.readOnly) return checkReadOnlyAssertion(publicClient, action);

      const actionFrom = action.from?.toLowerCase();
      const isOurTransaction =
        !actionFrom ||
        (env.account && actionFrom === env.account.toLowerCase());

      if (isOurTransaction) {
        if (action.chainId === undefined) {
          throw new Error(
            `Transaction to ${action.to ?? "<deploy>"} is missing chainId`,
          );
        }
        const chainId = action.chainId;
        const sender = action.from ?? env.account;
        checkWalletSender(ctx, sender);
        const account = ctx.walletClient.account ?? sender;
        if (!account)
          throw new Error(
            "A transaction requires a configured sender or wallet account",
          );

        let gasLimit: bigint | undefined = action.gas;
        if (gasLimit === undefined && env.maximizeGasLimit) {
          gasLimit = 16_777_216n;
        }

        const request = {
          account,
          chain: chainFor(chainId, ctx),
          to: action.to,
          data: action.data,
          value: action.value,
          gas: gasLimit,
          maxFeePerGas: action.maxFeePerGas,
          maxPriorityFeePerGas: action.maxPriorityFeePerGas,
          nonce: action.nonce,
        };
        const priced: Awaited<ReturnType<typeof priceThroughGateway>> =
          action.rpcUrl
            ? { rpcUrl: action.rpcUrl }
            : await priceThroughGateway(action, chainId, request, ctx, env);
        // Neither the action nor a quote sized it: the command's own
        // estimate, where the sending chain cannot estimate it.
        request.gas ??= action.fallbackGas;
        const rpcUrl = priced.rpcUrl;
        checkRunning(ctx.signal);
        let tx: Hash;
        try {
          tx = rpcUrl
            ? await sendThrough(rpcUrl, chainId, request, ctx)
            : await ctx.walletClient.sendTransaction(request);
        } catch (err) {
          // A cross-chain transaction the gateway would not price is refused
          // by it with its tariff; say why it could not be priced.
          if (priced.refused && /tariff/i.test(String((err as Error)?.message)))
            throw new Error(
              `${(err as Error).message}\n${await refusalReason(priced, request, ctx)}`,
            );
          throw err;
        }
        reportSubmission(ctx, tx);
        const receipt = await waitForSubmittedTransaction(
          ctx.getPublicClient(chainId),
          tx,
          ctx.onSent,
        );
        if (receipt.status === "reverted") {
          // A `RevertError`, not a plain one: sent with an explicit gas
          // limit viem skips estimation, so this is the only place the
          // chain's refusal surfaces — and the revert captures must see it
          // as a revert.
          throw new RevertError(
            `Transaction reverted on-chain: ${receipt.transactionHash}${
              rpcUrl
                ? ` — it was meant to be submitted through ${rpcUrl}; check the wallet's RPC for this network`
                : ""
            }`,
            undefined,
            receipt.blockNumber,
          );
        }
        checkReceiptOutcome(action, receipt);
        // The transaction box reports the confirmation.
        return receipt;
      }

      if (!action.to) {
        throw new Error(
          "Cannot observe contract deployment transactions from other signers",
        );
      }
      let used = observedHashes.get(publicClient);
      if (!used) observedHashes.set(publicClient, (used = new Set()));
      const observed = await observeMatchingTransaction(
        {
          to: action.to,
          data: action.data,
          value: action.value ?? 0n,
          nonce: action.nonce,
          from: action.from!,
          publicClient,
          signal: ctx.signal,
        },
        used,
      );
      checkRunning(ctx.signal);
      reportSubmission(ctx, observed.hash);
      // The observed transaction is mined but may have reverted: the
      // transaction box only confirms a receipt that says it succeeded.
      const receipt = await publicClient.getTransactionReceipt({
        hash: observed.hash,
      });
      checkSubmittedReceipt(receipt, observed.hash);
      // The block and receipt are separate reads. A reorganization can
      // put the same transaction in a different execution context.
      if (
        (receipt.blockNumber != null &&
          blockOf(receipt) !== observed.blockNumber) ||
        (receipt.blockHash != null &&
          observed.blockHash != null &&
          receipt.blockHash.toLowerCase() !==
            observed.blockHash.toLowerCase()) ||
        (receipt.transactionIndex != null &&
          observed.transactionIndex != null &&
          receipt.transactionIndex !== observed.transactionIndex)
      )
        throw new Error(
          `Receipt position disagrees with the observed transaction ${observed.hash}. Check the chain before retrying.`,
        );
      if (receipt.status === "reverted")
        throw new RevertError(
          `Transaction from ${truncateAddress(action.from!)} reverted on-chain: ${observed.hash}`,
          undefined,
          receipt.blockNumber,
        );
      if (action.receiptCheck) checkReceiptOutcome(action, receipt);
      return receipt;
    },

    async batched(action, ctx) {
      const { actions, chainId } = action;
      if (actions.length === 0) return;

      const calls = walletBatchCalls(action);

      // A wallet batch (EIP-5792) carries no fees: a call that crosses
      // chains through it cannot pay the settlement the gateway asks for,
      // and the gateway would refuse the whole batch after the wallet
      // prompt. Say so before asking.
      if (env.gatewayFor?.(chainId) && actions.some((a) => a.crossChain)) {
        throw new Error(
          "A wallet batch cannot carry the fee a cross-chain call pays for its settlement. Send the cross-chain calls as their own transactions, or run the block through a Safe (safe:execute) to make them atomic.",
        );
      }

      checkWalletSender(ctx, action.from);
      const chain = chainFor(chainId, ctx);
      checkRunning(ctx.signal);
      await ctx.walletClient.switchChain({ id: chainId });
      checkRunning(ctx.signal);

      let id: string;
      try {
        ({ id } = await ctx.walletClient.sendCalls({
          account: ctx.walletClient.account ?? action.from,
          chain: chain,
          forceAtomic: true,
          calls,
        }));
      } catch (err) {
        checkRunning(ctx.signal);
        if (classifyError(err).kind === "rejected") throw err;
        const tooLarge = batchTooLarge(err, actions.length);
        if (tooLarge) throw tooLarge;
        // A wallet without batches can still send one transaction through
        // the account's EIP-7702 delegation.
        if (walletCannotBatch(err))
          return sendThroughDelegation(action, calls, err, ctx, env);
        throw err;
      }

      if (typeof id !== "string" || !id.trim())
        throw new Error(
          "Wallet did not return a batch ID. Check the wallet before retrying.",
        );
      const result = await ctx.walletClient.waitForCallsStatus({ id });
      if (result.id !== undefined && result.id !== id)
        throw new Error(
          "Wallet returned the status of a different batch. Check the wallet before retrying.",
        );
      if (result.chainId !== undefined && result.chainId !== chainId)
        throw new Error(
          `Wallet reported the submitted batch on chain ${result.chainId}, expected chain ${chainId}. Check the wallet before retrying.`,
        );
      // The wallet only hands over a hash with the receipts, including
      // when the transaction was mined but the batch failed.
      const receipts = result.receipts ?? [];
      const last = receipts.at(-1);
      if (isTxHash(last?.transactionHash)) ctx.onSent?.(last.transactionHash);
      if (result.atomic !== true && receipts.length > 1)
        throw new Error(
          "The wallet returned multiple transactions without confirming atomic execution. They may be non-atomic. Check which calls executed before retrying.",
        );
      // Only a complete revert can be captured as one. A partial failure
      // can leave earlier calls on chain, even with a single receipt.
      const hashes = last
        ? receiptHashes({
            transactionHashes: receipts.map((r) => r.transactionHash),
          })
        : undefined;
      const reverted = receipts.some(
        (r) => receiptStatus(r.status) === "reverted",
      );
      if (
        (result.statusCode >= 600 && result.statusCode < 700) ||
        (reverted &&
          !receipts.every(
            (r) =>
              receiptStatus(r.status) === "reverted" &&
              blockOf(r) !== undefined,
          ))
      )
        throw new Error(
          "Wallet batch may have executed partially. Check which calls executed before retrying.",
        );
      if (reverted && last)
        throw new RevertError(
          `Batch transaction reverted: ${last.transactionHash}`,
          undefined,
          blockOf(last),
        );
      if (result.status !== "success") {
        throw new Error(
          `Transaction batch failed on ${chain?.name || "unknown chain"}`,
        );
      }

      // Aggregate logs from all receipts for event capture support.
      if (last && hashes) {
        // The overall status cannot repair contradictory or incomplete
        // receipts. Check each one's evidence before merging their logs.
        const allLogs = receipts.flatMap((receipt) => {
          if (
            receiptStatus(receipt.status) !== "success" ||
            blockOf(receipt) === undefined ||
            !Array.isArray(receipt.logs)
          )
            throw new Error(
              "Wallet batch receipt is missing a confirmed outcome, block or logs. Check the wallet before retrying.",
            );
          for (const log of receipt.logs) checkLogOrigin(receipt, log);
          return receipt.logs;
        });
        checkReceiptOutcome(action, { logs: allLogs });
        return {
          // Every call succeeded (checked above): the batch is mined.
          status: "success",
          blockNumber: blockOf(last),
          logs: allLogs,
          ...(hashes.length === 1
            ? { transactionHash: hashes[0] }
            : { transactionHashes: hashes }),
        };
      }

      // Wallet executed the batch but didn't return receipts (EIP-5792
      // receipts are optional). Without logs, event captures cannot be
      // resolved, so fail explicitly rather than letting downstream code
      // silently receive undefined.
      throw new Error(
        "Wallet did not return transaction receipts for the batch — event capture requires receipt logs",
      );
    },

    async wallet(action, ctx) {
      if (action.method === "wallet_switchEthereumChain") {
        const chainId = Number((action.params[0] as any).chainId);
        await switchOrAddChain(
          ctx.walletClient,
          chainId,
          ctx.transports,
          ctx.signal,
        );
        return;
      }
      checkRunning(ctx.signal);
      return ctx.walletClient.request({
        method: action.method as any,
        params: action.params as any,
      });
    },

    async rpc(action, ctx) {
      return ctx.getPublicClient().request({
        method: action.method as any,
        params: action.params as any,
      });
    },

    async terminal(action, ctx) {
      if (action.command === "wait") {
        const seconds = Number(action.args.seconds ?? 0);
        await sleep(seconds * 1000, ctx.signal);
        return;
      }
      if (action.command.startsWith("io."))
        throw new Error("This execution host does not support local I/O");
      ctx.report.note(
        phrase("Terminal action: $command $args", {
          command: action.command,
          args: JSON.stringify(action.args),
        }),
      );
    },
  };
}

// ---------------------------------------------------------------------------
// Script execution entry point
// ---------------------------------------------------------------------------

/**
 * Interpret `source` and execute every produced action with
 * `walletClient`. Dispatch per action type is built in; override any of
 * them via `options.handlers` (with `ctx.next(action)` delegating back).
 */
export async function executeScript(
  source: string,
  registry: ModuleRegistry,
  config: EvmlConfig,
  walletClient: WalletClient | undefined,
  options: ExecuteOptions = {},
): Promise<ExecutionResult> {
  const logs: string[] = [];
  const executed: { action: Action; result?: unknown }[] = [];

  const account =
    config.account ?? (walletClient?.account?.address as Address | undefined);

  const interpreter = new Interpreter(registry, { ...config, account });
  interpreter.registerLogListener((line) => {
    logs.push(line);
  });

  const startingChain = config.chainId ?? mainnet.id;
  const getPublicClient = (chainId = startingChain): PublicClient => {
    const supplied = options.publicClient;
    if (supplied && (supplied.chain?.id ?? startingChain) === chainId)
      return supplied;
    const client = clientForChain(chainId, config.transports);
    if (!client)
      throw new Error(`No public client available for chain ${chainId}`);
    return client;
  };

  // A chain's gateway sees every transaction it is asked to price: only a
  // script that loads the module declaring it uses it.
  const loaded = collectScriptUsage(source)?.loaded ?? new Set<string>();
  const defaults = makeDefaultHandlers({
    account,
    maximizeGasLimit: options.maximizeGasLimit ?? false,
    gatewayFor: (chainId) => {
      const owner = registry.gatewayModule(chainId);
      return owner !== undefined && loaded.has(owner)
        ? chainGateway(chainId)
        : undefined;
    },
  });

  const runDefault = (action: Action, ctx: ActionHandlerCtx) => {
    if (isForkAction(action))
      throw new Error(
        "only a simulation can change what a chain holds without a transaction",
      );
    checkRunning(ctx.signal);
    if (isTransactionAction(action)) return defaults.transaction(action, ctx);
    switch (action.type) {
      case "smartBatch":
        return defaults.smartBatch(action, ctx);
      case "batched":
        return defaults.batched(action, ctx);
      case "wallet":
        return defaults.wallet(action, ctx);
      case "rpc":
        return defaults.rpc(action, ctx);
      case "terminal":
        return defaults.terminal(action, ctx);
    }
  };

  // Handlers stop on cancel, and when the run fails under them (a killed
  // or crashed worker leaves proxied wallet prompts nobody awaits).
  const handlerController = new AbortController();
  const handlerSignal = handlerController.signal;
  const stopHandlers = () => handlerController.abort(options.signal?.reason);
  if (options.signal?.aborted) stopHandlers();
  else options.signal?.addEventListener("abort", stopHandlers, { once: true });

  // One context per dispatch, so `next` keeps the action's send report.
  const contextFor = (
    action: Action,
    report?: ActionReport,
  ): ActionHandlerCtx => {
    const chainId = "chainId" in action ? action.chainId : undefined;
    const ctx: ActionHandlerCtx = {
      get walletClient() {
        if (!walletClient)
          throw new Error(
            "Wallet access is required to sign or send; connect a wallet or configure --wallet-rpc and --account",
          );
        return walletClient;
      },
      getPublicClient: (id = chainId) => getPublicClient(id),
      report: interpreter.report,
      signal: handlerSignal,
      transports: config.transports,
      onSent: report ? (hash) => report.sent(hash) : undefined,
      onStatus: report?.status ? (state) => report.status?.(state) : undefined,
      next: (action) => runDefault(action, ctx),
    };
    return ctx;
  };

  const dispatch = async (
    action: Action,
    report?: ActionReport,
  ): Promise<unknown> => {
    const ctx = contextFor(action, report);
    checkRunning(handlerSignal);
    if (
      !walletClient &&
      !isTransactionAction(action) &&
      action.type === "wallet" &&
      action.method === "wallet_switchEthereumChain"
    )
      return;
    const handlers = options.handlers;
    let result: unknown;
    if (handlers && isTransactionAction(action) && handlers.transaction) {
      result = await handlers.transaction(action, ctx);
    } else if (
      handlers &&
      !isTransactionAction(action) &&
      !isForkAction(action) &&
      handlers[action.type]
    ) {
      result = await (handlers[action.type] as any)(action, ctx);
    } else {
      result = await runDefault(action, ctx);
    }
    // A host can finish a pending request after cancellation. Do not
    // pass its answer back to the runner as a completed action.
    checkRunning(handlerSignal);
    executed.push({ action, result });
    return result;
  };

  const runInterpret: InterpretRunner =
    options.interpretRunner ??
    (async (src, dispatchFn, hooks) => {
      await interpreter.interpret(
        src,
        (action, report) => dispatchFn(action, report),
        { signal: hooks.signal },
      );
    });

  try {
    checkRunning(handlerSignal);
    if (walletClient && (options.prepareChains ?? true)) {
      await prepareChainsForScript(
        walletClient,
        source,
        config.transports,
        options.prepareChain,
        { chainId: config.chainId, signal: handlerSignal },
      );
      checkRunning(handlerSignal);
    }
    await runInterpret(source, dispatch, {
      account,
      onEntry: (entry) => interpreter.show(entry),
      onOutput: (message) => interpreter.output(message),
      onLine: (line) => config.onLine?.(line),
      signal: options.signal,
    });
    checkRunning(handlerSignal);
    return { executed, exited: false, logs };
  } catch (err) {
    if (err instanceof ExitSignal) {
      return { executed, exited: true, logs };
    }
    stopHandlers();
    throw err;
  } finally {
    options.signal?.removeEventListener("abort", stopHandlers);
  }
}
