import type {
  Action,
  BlockExpressionNode,
  CallFrame,
  CommandReport,
  ComposeCtx,
  ComposeFork,
  ComposeTx,
  EntryHandle,
  OpenCalls,
  PendingTask,
  PreparedActions,
  ReceiptLog,
  Report,
  RootSimulation,
  SimulationScope,
  SimulationSession,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  ControlFlowSignal,
  chainLabel,
  checkReceiptEvents,
  detailOf,
  detectDelegation,
  ErrorException,
  isBatchedAction,
  isForkAction,
  isRpcAction,
  isSmartBatchAction,
  isTerminalAction,
  isTransactionAction,
  isWalletAction,
  ProjectionError,
  phrase,
  RevertError,
  resolveChain,
  type SimCapability,
  type SimulatedTransfer,
  simulatedTasks,
  synthesizeChain,
  type Task,
  timeText,
} from "@evmcrispr/sdk";
import { CORE_ADDRESS, checkReadOnlyAssertion } from "@evmcrispr/sdk/onchain";
import {
  type Address,
  createPublicClient,
  custom,
  encodeAbiParameters,
  getAddress,
  type Hex,
  isAddressEqual,
  keccak256,
  numberToHex,
  type PublicClient,
  slice,
  toHex,
  zeroAddress,
} from "viem";
import type Sim from "..";
import type { SimMode } from "..";
import { ARB_SYS, ARB_SYS_BYTECODE, needsArbSys } from "./arb-sys";
import {
  type BalanceChange,
  type IncludedTransaction,
  rawTransactionAction,
} from "./backend";
import { foldBalanceChanges, tracedBalanceChanges } from "./balance-changes";
import { ComposeUnsupported } from "./composer";
import {
  DELEGATOR_ADDRESS,
  DELEGATOR_BYTECODE,
  delegationDesignator,
  encodeBatchExecute,
} from "./delegate";
import {
  DELEGATECALL_SHADOW,
  delegatecallData,
  delegatecallStub,
  delegatecallSuggestionLog,
} from "./delegatecall";
import { ForkEntry } from "./fork-entry";
import { collectSwitchTargets, ForkManager, type TenderlyAuth } from "./forks";
import { checkSender, IncludedRevert } from "./history";
import { rpcPrefix } from "./modes";
import { nodeRevert, sendToNode } from "./node-transaction";
import { matchesSourceEvent, type PendingDelivery, relaysOf } from "./relay";
import { buildWaitActions } from "./wait";

const BALANCE_OF_ABI = [
  {
    type: "function",
    name: "balanceOf",
    inputs: [{ name: "", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const;

// How many storage slots to probe when locating a token's balance mapping.
const DEAL_MAX_SLOT = 25;
/** The gas of a call made on its own: what a block has on most chains. */
const INNER_GAS = 30_000_000n;

/** Why a run gives no suggestions rather than ones it cannot vouch for. */
class SuggestionsError extends Error {}

/** What a scope is asked to be. What it does not say comes from the scope
 *  around it. */
export interface ScopeOptions {
  using?: SimMode;
  /** The chain to start on, when it is not the script's. */
  chainId?: number;
  blockNumber?: number;
  auth?: TenderlyAuth;
  from?: Address;
  base?(chainId: number): Promise<number>;
  /** Send a batch only as its account already can. */
  established?: boolean;
  /** What the scope runs, for the chains it names. */
  body: BlockExpressionNode["body"];
  report: Report & Pick<CommandReport, "entry">;
}

/** A running scope, as the code that opened it drives it. */
export interface OpenScope extends RootSimulation {
  readonly mode: SimMode;
}

/** What else a scope inside this one needs of it. */
interface Scope extends SimulationSession {
  readonly mode: SimMode;
  readonly relay: RelayState;
  /** Its forks; none while nothing needed them. */
  forks(): ForkManager | undefined;
  /** Whether anything was done to them. */
  changed(): boolean;
  /** The block a host pinned, and its chain: the one the script is on when
   *  the first fork starts. */
  readonly pin: { chainId?: number; readonly blockNumber?: number };
  readonly auth?: TenderlyAuth;
}

/** The transfers on their way in one scope. */
interface RelayState {
  pending: PendingDelivery[];
  /** Those that reached their destination. */
  delivered: PendingDelivery[];
  /** Those the script can claim now. */
  claimable: Set<PendingDelivery>;
  confirmations: Map<PendingDelivery, (log: ReceiptLog) => boolean>;
  standIns: Map<
    PendingDelivery,
    { address: Address; code: Hex; shadow?: Address; balance?: bigint }[]
  >;
  seq: number;
}

/** What a scope inside another starts with: changes to it stay there. */
const inherited = (from?: RelayState): RelayState => ({
  pending: [...(from?.pending ?? [])],
  delivered: [...(from?.delivered ?? [])],
  claimable: new Set(from?.claimable),
  confirmations: new Map(from?.confirmations),
  standIns: new Map(from?.standIns),
  seq: from?.seq ?? 0,
});

/** What the suggestions of one chain are read from. */
interface ChainRun {
  logs: ReceiptLog[];
  executor?: Address;
  payer?: Address;
  nativeBefore?: bigint;
  /** Where the chain's own currency went. A chain logs transfers of it only
   *  from Glamsterdam (EIP-7708), and never fees, so each transaction's
   *  state changes are read instead, which holds on every chain: the
   *  in-process backends report them, and a node is asked for its state
   *  diff. Folded per account (first before, last after). */
  nativeChanges: Map<Address, { before: bigint; after?: bigint }>;
  miner?: Promise<Address | undefined>;
  /** Set when a transaction's state changes could not be read: the
   *  suggestions would then miss where its currency went, so none are
   *  given and the chain says why. */
  untraced?: string;
}

const scopeOf = (module: Sim) => module.context.simulation as Scope | undefined;

/** The forks a scope starts from: its own, or those of the scope around it
 *  as that one left them. */
async function startingPoint(
  parent: Scope | undefined,
  options: ScopeOptions,
  chainId: number,
  /** The chain the script is on. */
  current: number,
): Promise<{
  mode: SimMode;
  shared?: ForkManager;
  blockNumber?: number;
  /** The shared forks have not been on the chain: it starts at the block. */
  apart?: boolean;
}> {
  const auth = options.auth ?? parent?.auth;
  const mode: SimMode =
    options.using ??
    (options.auth
      ? "tenderly"
      : (parent?.mode ?? (auth ? "tenderly" : "revm")));
  const around = parent?.forks();
  if (parent && !around) parent.pin.chainId ??= current;
  const pinned =
    parent?.pin.chainId === chainId ? parent.pin.blockNumber : undefined;
  if (!parent || !around)
    return { mode, blockNumber: options.blockNumber ?? pinned };

  if (
    mode === parent.mode &&
    parent.changed() &&
    around.startsAnywhere &&
    options.blockNumber !== undefined &&
    (await around.headOf(chainId)) === undefined
  )
    return {
      mode,
      shared: around,
      blockNumber: options.blockNumber,
      apart: true,
    };
  const sameBlock = async () =>
    options.blockNumber === undefined ||
    options.blockNumber === (await around.headOf(chainId));
  if (mode === parent.mode && (parent.changed() || (await sameBlock()))) {
    if (!(await sameBlock()))
      throw new ErrorException(
        `this fork cannot start at block ${options.blockNumber}: it has to inherit what the simulation around it already changed. Leave out --block-number, or put the fork before those changes.`,
      );
    return { mode, shared: around };
  }
  if (parent.changed())
    throw new ErrorException(
      `this fork cannot run --using ${mode}: it has to inherit what the simulation around it already changed on its ${parent.mode} fork. Leave out --using, or put the fork before those changes.`,
    );
  return {
    mode,
    blockNumber:
      options.blockNumber ?? (await around.headOf(chainId)) ?? pinned,
  };
}

/** A box nobody is shown. */
const noBox = (): EntryHandle =>
  new Proxy({} as EntryHandle, { get: () => () => {} });

/** A fork in a script that is only prepared starts from what the actions
 *  before it leave: they run first, in a scope around it. */
async function openAfter(
  module: Sim,
  options: ScopeOptions,
  prepared: PreparedActions,
): Promise<OpenScope> {
  const { context } = module;
  const account = await module.getConnectedAccount().catch(() => undefined);
  const chainId = await module.getChainId();
  const around = await openScope(
    module,
    {
      using: options.using,
      auth: options.auth,
      body: options.body,
      report: { ...options.report, entry: noBox },
      base: (id) => prepared.base(id),
    },
    { lazy: true, unseen: true },
  );
  const go = (id: number) =>
    around.execute({
      type: "wallet",
      method: "wallet_switchEthereumChain",
      params: [{ chainId: numberToHex(id) }],
    });
  try {
    for (const step of prepared.steps) {
      context.setConnectedAccount(step.account);
      if ((await module.getChainId()) !== step.chainId) await go(step.chainId);
      await around.execute(step.action);
    }
    await go(chainId);
    context.setConnectedAccount(account);
    const scope = await openScope(module, options);
    return {
      ...scope,
      async close(failure) {
        try {
          return await scope.close(failure);
        } finally {
          await around.close();
        }
      },
    };
  } catch (error) {
    await around.close({ error });
    throw error;
  }
}

/**
 * Opens a scope of simulation, as `module.context.simulation` until it is
 * closed: the whole script (`lazy`, which starts no fork until something
 * needs one), or a `sim:fork`, which starts from what the scope around it
 * changed and leaves that one as it was.
 */
export async function openScope(
  module: Sim,
  options: ScopeOptions,
  { lazy = false, unseen = false }: { lazy?: boolean; unseen?: boolean } = {},
): Promise<OpenScope> {
  const { context } = module;
  const { prepared } = context;
  if (!context.simulation && !lazy && prepared?.steps.length)
    return openAfter(module, options, prepared);
  const parent = scopeOf(module);
  // The script's own account, chain and client, put back once it ends.
  const previousAccount = await module
    .getConnectedAccount()
    .catch(() => undefined);
  const previousChainId = await module.getChainId();
  const previousClient = parent && (await module.getClient());
  const startChainId = options.chainId ?? previousChainId;

  const scope: SimulationScope = {
    success: false,
    actions: [],
    chains: {},
    pendingTasks: [],
    forks: [],
  };
  const from = await startingPoint(
    parent,
    options,
    startChainId,
    previousChainId,
  );
  const { mode } = from;
  const auth = options.auth ?? parent?.auth;
  const prefix = rpcPrefix(mode);
  const relay = inherited(parent?.relay);
  const suggest = unseen ? undefined : context.suggest;

  let activeChainId = startChainId;
  let changed = parent !== undefined && from.shared ? parent.changed() : false;
  let started: ForkManager | undefined;
  let manager!: ForkManager;
  let entry!: ForkEntry;
  /** Undoes, in the forks it shares, what the scope did. */
  let undo: (() => Promise<void>) | undefined;
  /** Clients of a scope that has no fork yet: their first read starts it. */
  const waiting = new WeakSet<PublicClient>();

  let starting: Promise<void> | undefined;
  const start = (): Promise<void> => {
    starting ??= begin();
    return starting;
  };
  const begin = async (): Promise<void> => {
    const chainId = activeChainId;
    const targets = collectSwitchTargets(options.body);
    entry = new ForkEntry(module, options.report, mode, chainId, targets);
    try {
      if (from.shared) {
        manager = from.shared;
        const back = await manager.snapshot();
        undo = from.apart
          ? async () => {
              await back();
              manager.forget(chainId);
            }
          : back;
        await manager.activate(
          chainId,
          from.apart ? from.blockNumber : undefined,
        );
      } else {
        manager = new ForkManager(module, mode, {
          blockNumber: from.blockNumber,
          base: options.base,
          auth,
          // The environments API needs every network at creation time, so
          // the script is scanned for literal switch targets upfront.
          multichainTargets:
            mode === "tenderly-multichain" ? targets : undefined,
        });
        session.pin.chainId ??= chainId;
        await manager.init(chainId);
      }
    } catch (err) {
      entry.stopped(err, []);
      throw err;
    }
    started = manager;
    entry.running(chainId, manager.tenderlyLinks);
    if (!lazy || waiting.has(await module.getClient()))
      context.setClient(manager.active.publicClient);
    await prepareFork(chainId);
  };

  /** A client of `chainId` that starts the scope's forks with its first
   *  read of the chain. */
  const clientToCome = (chainId: number): PublicClient => {
    const client = createPublicClient({
      chain: resolveChain(chainId) ?? synthesizeChain(chainId),
      transport: custom(
        {
          async request(args) {
            if (args.method === "eth_chainId") return numberToHex(chainId);
            await start();
            const back = manager.active.chainId;
            const { publicClient } = await manager.activate(chainId);
            try {
              return await publicClient.request(args as never);
            } finally {
              await manager.activate(back);
            }
          },
        },
        // The fork's own client asks again when it has to.
        { retryCount: 0 },
      ),
    }) as PublicClient;
    waiting.add(client);
    return client;
  };

  // ── What the scope did, by chain ─────────────────────────────────────

  const runs = new Map<number, ChainRun>();
  /** Before the first transaction on a chain: what its suggestions compare
   *  with. Nothing here may fail the fork: a simulation needs no account,
   *  and a suggestion is an extra. */
  const runOf = async (chainId: number): Promise<ChainRun> => {
    let run = runs.get(chainId);
    if (run) return run;
    run = { logs: [], nativeChanges: new Map() };
    runs.set(chainId, run);
    if (!suggest) return run;
    run.payer = await module.getConnectedAccount().catch(() => undefined);
    run.executor = suggest.executor ?? run.payer;
    if (run.executor)
      run.nativeBefore = await manager.active.publicClient
        .getBalance({ address: run.executor })
        .catch(() => undefined);
    return run;
  };

  /** Keeps a transaction that is in a block, once. */
  const record = (
    action: Action,
    from: Address,
    receipt: {
      status?: string;
      transactionHash?: Hex;
      blockNumber?: bigint;
      gasUsed?: bigint | number;
      effectiveGasPrice?: bigint;
    },
  ): void => {
    const chainId = manager.active.chainId;
    const chain = (scope.chains[chainId] ??= {
      transactions: [],
      gas: { used: 0n, paid: 0n, byPayer: {} },
    });
    const used = BigInt(receipt.gasUsed ?? 0);
    const paid = used * (receipt.effectiveGasPrice ?? 0n);
    const payer = getAddress(from);
    chain.transactions.push({
      hash: receipt.transactionHash,
      status: receipt.status === "reverted" ? "reverted" : "success",
      payer,
      blockNumber: receipt.blockNumber,
      gas: { used, paid },
      ...("noGas" in action && action.noGas ? { noGas: true as const } : {}),
    });
    const share = (chain.gas.byPayer[payer] ??= { used: 0n, paid: 0n });
    for (const sum of [chain.gas, share]) {
      sum.used += used;
      sum.paid += paid;
    }
  };

  // ── Cross-chain relay ────────────────────────────────────────────────

  const markDelivered = (delivery: PendingDelivery) => {
    relay.confirmations.delete(delivery);
    relay.standIns.delete(delivery);
    relay.claimable.delete(delivery);
    const at = relay.pending.indexOf(delivery);
    if (at === -1) return;
    relay.pending.splice(at, 1);
    relay.delivered.push(delivery);
  };
  /** Direct claims without a confirmation event, and their cleanup. */
  const afterClaim = new WeakMap<
    Action,
    { delivery: PendingDelivery; undo: Action[] }
  >();

  /** Gives the fork of a chain what its real node has built in. */
  const prepareFork = async (forkId: number): Promise<void> => {
    if (manager.prepared.has(forkId)) return;
    manager.prepared.add(forkId);
    const note = manager.active.backend?.note;
    if (note) entry.say(note);
    if (needsArbSys(forkId, mode))
      await execAction(
        {
          type: "rpc",
          method: `${prefix}_setCode`,
          params: [ARB_SYS, ARB_SYS_BYTECODE],
        },
        { relayScan: false },
      );
  };

  const activateFork = async (dstChainId: number): Promise<void> => {
    activeChainId = dstChainId;
    if (!started && !starting) {
      context.setClient(clientToCome(dstChainId));
      return;
    }
    await start();
    const handle = await manager.activate(dstChainId);
    // `switch` already rebuilt the interpreter client against the real
    // chain at interpret time — repair it to point at the fork.
    context.setClient(handle.publicClient);
    entry.running(dstChainId, manager.tenderlyLinks);
    await prepareFork(dstChainId);
  };

  const scanAndQueue = async (receipt: {
    logs: readonly unknown[];
    transactionHash?: string;
  }): Promise<void> => {
    const logs = receipt.logs as ReceiptLog[];
    // A projection shows what the script did, not what others will do.
    if (options.established || logs.length === 0) return;
    const srcChainId = manager.active.chainId;
    for (const [delivery, confirms] of relay.confirmations)
      if (delivery.dstChainId === srcChainId && logs.some(confirms))
        markDelivered(delivery);
    const relays = await relaysOf(module);
    for (const log of logs) {
      for (const { relay: by, module: of } of relays) {
        if (
          !by.recognize ||
          !by.events(srcChainId).some((event) => matchesSourceEvent(log, event))
        )
          continue;
        const name = by.name ?? by.id;
        const parsed = await by
          .recognize(of, log, { srcChainId, txLogs: logs })
          .catch((err) => {
            options.report.warn(
              phrase("$name logged something that could not be read: $why", {
                name,
                why: err instanceof Error ? err.message : String(err),
              }),
            );
            return undefined;
          });
        if (!parsed) continue;
        relay.pending.push({
          relay: by,
          module: of,
          srcChainId,
          dstChainId: parsed.dstChainId,
          log,
          txLogs: logs,
          seq: relay.seq++,
          note: parsed.note,
          txHash: receipt.transactionHash?.toLowerCase(),
          claim: parsed.claim,
        });
        if (parsed.dstChainId !== srcChainId)
          entry.say(
            `The ${name} transfer from ${chainLabel(srcChainId)} to ${chainLabel(parsed.dstChainId)} is on its way` +
              (parsed.note ? ` (${parsed.note})` : "") +
              (parsed.claim ? ", where it has to be claimed" : ""),
          );
      }
    }
  };

  const deliveryActions = (
    delivery: PendingDelivery,
    to: Report,
    claiming?: { collected: boolean; task: Task },
  ): Promise<Action[]> =>
    delivery.relay.deliver!(delivery.module, delivery.log, {
      srcChainId: delivery.srcChainId,
      dstChainId: delivery.dstChainId,
      txLogs: delivery.txLogs,
      claim: claiming
        ? {
            ...claiming,
            sequence: delivery.seq,
            standIn(...contracts) {
              relay.standIns.set(delivery, contracts);
            },
            confirmedBy(matches) {
              relay.confirmations.set(delivery, matches);
            },
          }
        : undefined,
      report: to,
    });

  /** What others do for a transfer: no change of chain does it. */
  const advance = async (
    delivery: PendingDelivery,
    to: Report,
  ): Promise<void> => {
    if (!relay.pending.includes(delivery) || relay.claimable.has(delivery))
      return;
    const { srcChainId, dstChainId, claim } = delivery;
    if (claim) {
      relay.claimable.add(delivery);
      return;
    }
    const name = delivery.relay.name ?? delivery.relay.id;
    entry.say(
      `Delivering the ${name} transfer from ${chainLabel(srcChainId)} to ${chainLabel(dstChainId)}`,
    );
    await act(dstChainId, () => deliveryActions(delivery, to));
    markDelivered(delivery);
  };

  const stateOf = (delivery: PendingDelivery): SimulatedTransfer["state"] => {
    if (!relay.pending.includes(delivery)) return "done";
    return relay.claimable.has(delivery) ? "claimable" : "pending";
  };

  const transfers: SimulationSession["transfers"] = () =>
    [...relay.pending, ...relay.delivered]
      .sort((a, b) => a.seq - b.seq)
      .map(asTransfer);

  const asTransfer = (found: PendingDelivery): SimulatedTransfer => {
    const { srcChainId, dstChainId } = found;
    return {
      txHash: found.txHash as Hex,
      log: found.log,
      handlerId: found.relay.id,
      txLogs: found.txLogs,
      srcChainId,
      dstChainId,
      state: stateOf(found),
      advance: (to) => advance(found, to),
      claim: async (to, claiming) => {
        const { collected } = claiming;
        const actions = await deliveryActions(found, to, claiming);
        const at = actions.findLastIndex(isTransactionAction);
        if (at === -1)
          throw new ErrorException("No claim transaction was prepared");
        const claim = actions[at] as TransactionAction;
        const undo = actions.slice(at + 1);
        if (collected && claim.from)
          throw new ErrorException(
            "An impersonated claim cannot be sent by a batch. Claim it separately.",
          );
        // A direct retry after a reverted batch confirms by its own
        // receipt. It no longer needs the batch's stand-in or event.
        if (claim.from && relay.standIns.delete(found))
          relay.confirmations.delete(found);
        for (const action of actions.slice(0, at))
          await execAction(action, { relayScan: false });
        if (!relay.confirmations.has(found) || undo.length)
          afterClaim.set(claim, { delivery: found, undo });
        return [claim];
      },
    };
  };

  const _withImpersonation = async <T>(
    sender: string,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const walletClient = manager.active.walletClient;
    if (mode === "anvil" || mode === "hardhat") {
      await walletClient!.request({
        method: `${mode}_impersonateAccount` as any,
        params: [sender] as any,
      });
    }
    try {
      return await fn();
    } finally {
      if (mode === "anvil" || mode === "hardhat") {
        await walletClient!.request({
          method: `${mode}_stopImpersonatingAccount` as any,
          params: [sender] as any,
        });
      }
    }
  };

  // ── Virtual admin methods for relay deliveries ───────────────────────

  const readTokenBalance = (token: Address, owner: Address) =>
    manager.active.publicClient.readContract({
      address: token,
      abi: BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [owner],
    }) as Promise<bigint>;

  /** foundry-`deal` style: locate the balance slot by probing, then set it. */
  const addTokenBalance = async (
    token: Address,
    to: Address,
    added: bigint,
  ): Promise<void> => {
    if (added === 0n) return;
    const amount = (await readTokenBalance(token, to)) + added;
    const value32 = numberToHex(amount, { size: 32 });

    for (let slot = 0; slot < DEAL_MAX_SLOT; slot++) {
      const candidates = [
        // Solidity: keccak256(abi.encode(holder, uint256(slot)))
        keccak256(
          encodeAbiParameters(
            [{ type: "address" }, { type: "uint256" }],
            [to, BigInt(slot)],
          ),
        ),
        // Vyper: keccak256(abi.encode(uint256(slot), holder))
        keccak256(
          encodeAbiParameters(
            [{ type: "uint256" }, { type: "address" }],
            [BigInt(slot), to],
          ),
        ),
      ];
      for (const slotKey of candidates) {
        const prev = await manager.active.publicClient.getStorageAt({
          address: token,
          slot: slotKey,
        });
        await execAction(
          {
            type: "rpc",
            method: `${prefix}_setStorageAt`,
            params: [token, slotKey, value32],
          },
          { relayScan: false },
        );
        const balance = await readTokenBalance(token, to).catch(() => null);
        if (balance === amount) return;
        await execAction(
          {
            type: "rpc",
            method: `${prefix}_setStorageAt`,
            params: [token, slotKey, prev ?? numberToHex(0n, { size: 32 })],
          },
          { relayScan: false },
        );
      }
    }
    throw new ErrorException(
      `The fork could not credit ${token}: where it keeps its balances was not found`,
    );
  };

  const addNativeBalance = async (
    address: Address,
    added: bigint,
  ): Promise<void> => {
    const balance = await manager.active.publicClient.getBalance({
      address,
    });
    await execAction(
      {
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [address, toHex(balance + added)],
      },
      { relayScan: false },
    );
  };

  // ── Fork composers ───────────────────────────────────────────────────
  // A loaded module that stands in for a cross-chain operator (EEZ's
  // composer) prepares a transaction before it is sent: see
  // lib/composer.ts. Only anvil, hardhat and revm make blocks the composer
  // can fill; elsewhere it is told so through ComposeUnsupported.

  const localNode = mode === "anvil" || mode === "hardhat";
  const can = (
    { backend }: typeof manager.active,
    capability: SimCapability,
  ): boolean => {
    switch (capability) {
      case "blocks":
        return backend ? !!backend.runBlock : localNode;
      // `runBlock` gives the calls of each transaction.
      case "traces":
        return !backend || !!backend.runBlock;
      // A node has a Revm fork of its own for it (`inProcess`).
      case "openCalls":
        return !backend || !!backend.simContext;
    }
  };

  const forkOf = (handle: typeof manager.active): ComposeFork => {
    const { backend } = handle;
    const rpc = async (method: string, params: unknown[]): Promise<unknown> => {
      // An in-process fork is changed by actions: its client only reads.
      if (backend && method.startsWith("anvil_"))
        return backend.handleAction({ type: "rpc", method, params });
      return handle.publicClient.request({
        method: (method.startsWith("anvil_")
          ? `${prefix}_${method.slice("anvil_".length)}`
          : method) as any,
        params: params as any,
      });
    };
    return {
      chainId: handle.chainId,
      publicClient: handle.publicClient,
      rpc,
      async send(tx) {
        if (!can(handle, "blocks")) throw new ComposeUnsupported(mode);
        if (backend) {
          const [{ receipt }] = await runInBackend(handle, [tx]);
          return { status: receipt.status, hash: receipt.transactionHash };
        }
        const gas = tx.gas ?? (await gasFor(handle, tx));
        await coverGas(rpc, tx, gas);
        try {
          const dated = await manager.dateNextBlock(true);
          const hash = await submit(rpc, tx, gas);
          const receipt = await handle.publicClient.waitForTransactionReceipt({
            hash,
          });
          dated();
          return { status: receipt.status, hash };
        } finally {
          await rpc("anvil_stopImpersonatingAccount", [tx.from]);
        }
      },
    };
  };

  /** Runs `txs` in one block of an in-process fork. There is no gas to
   *  cover, as one that gives no fee is free: only what each of the first
   *  `funded` sends is given to its sender. */
  const runInBackend = async (
    handle: typeof manager.active,
    txs: (ComposeTx & { nonce?: number })[],
    funded = txs.length,
  ): Promise<IncludedTransaction[]> => {
    const backend = handle.backend!;
    const undo = await backend.snapshot();
    try {
      for (const { from, value = 0n } of txs.slice(0, funded)) {
        if (value === 0n) continue;
        const balance = await handle.publicClient.getBalance({ address: from });
        if (balance < value)
          await backend.handleAction({
            type: "rpc",
            method: `${prefix}_setBalance`,
            params: [from, toHex(balance + value)],
          });
      }
      return await backend.runBlock!(
        txs.map(({ nonce, ...tx }) => ({
          ...tx,
          chainId: handle.chainId,
          ...(nonce !== undefined && { nonce }),
        })),
      );
    } catch (err) {
      await undo();
      throw err;
    }
  };

  /** Send `tx` from its account, impersonated, without waiting. */
  const submit = async (
    rpc: ComposeFork["rpc"],
    tx: ComposeTx & { nonce?: number },
    gas: bigint,
  ): Promise<Hex> => {
    await rpc("anvil_impersonateAccount", [tx.from]);
    return (await rpc("eth_sendTransaction", [
      {
        from: tx.from,
        ...(tx.to && { to: tx.to }),
        data: tx.data ?? "0x",
        value: toHex(tx.value ?? 0n),
        gas: toHex(gas),
        ...(tx.maxFeePerGas !== undefined && {
          maxFeePerGas: toHex(tx.maxFeePerGas),
        }),
        ...(tx.maxPriorityFeePerGas !== undefined && {
          maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas),
        }),
        ...(tx.nonce !== undefined && { nonce: toHex(tx.nonce) }),
      },
    ])) as Hex;
  };

  /** The gas the node gives the block it mines next. The latest block can
   *  say another: on a fork just reset it is the chain's own, whose limit
   *  Anvil shows but does not take. */
  const nextGasLimit = async (handle: typeof manager.active): Promise<bigint> =>
    (await handle.publicClient.getBlock({ blockTag: "pending" })).gasLimit;

  /** Gas for a composer's own transaction: what the node estimates, with
   *  headroom, or a share of the block when it cannot estimate one. */
  const gasFor = async (
    handle: typeof manager.active,
    tx: ComposeTx,
    share = 2n,
  ): Promise<bigint> => {
    try {
      const estimated = await handle.publicClient.estimateGas({
        account: tx.from,
        to: tx.to,
        data: tx.data,
        value: tx.value,
      });
      return (estimated * 125n) / 100n;
    } catch {
      return (await nextGasLimit(handle)) / share;
    }
  };

  /** An operator pays for its own transactions; on a fork, nobody does:
   *  give its sender what the transaction can cost. */
  const coverGas = async (
    rpc: ComposeFork["rpc"],
    tx: ComposeTx,
    gas: bigint,
    balances?: Map<Address, Hex>,
  ): Promise<void> => {
    const [balance, price] = (await Promise.all([
      rpc("eth_getBalance", [tx.from, "latest"]),
      rpc("eth_gasPrice", []),
    ])) as [Hex, Hex];
    const perGas = tx.maxFeePerGas ?? BigInt(price) * 2n;
    const needed = gas * perGas + (tx.value ?? 0n);
    if (BigInt(balance) < needed) {
      const address = tx.from.toLowerCase() as Address;
      if (balances && !balances.has(address)) balances.set(address, balance);
      await rpc("anvil_setBalance", [tx.from, toHex(BigInt(balance) + needed)]);
    }
  };

  /** `before` priced to land before `tx`: the node fills a block with the
   *  best paid first, and a transaction may name its own fees. */
  const aheadOf = async (
    rpc: ComposeFork["rpc"],
    before: ComposeTx[],
    tx: ComposeTx,
  ): Promise<ComposeTx[]> => {
    if (tx.maxFeePerGas === undefined && tx.maxPriorityFeePerGas === undefined)
      return before;
    const price = BigInt((await rpc("eth_gasPrice", [])) as Hex);
    const bid =
      price * 2n + (tx.maxFeePerGas ?? 0n) + (tx.maxPriorityFeePerGas ?? 0n);
    return before.map((t, i) => {
      const fee = bid + BigInt(before.length - i);
      return { ...t, maxFeePerGas: fee, maxPriorityFeePerGas: fee };
    });
  };

  /** Mine `txs` in one block; their hashes, in order. A `paid` one has its
   *  gas covered first: an operator's, or any in a trial. When the node
   *  refuses one, those already sent are dropped: the next block is not
   *  theirs. `dated` is to be called for a block that stays. */
  const inOneBlock = async (
    rpc: ComposeFork["rpc"],
    txs: {
      tx: ComposeTx & { nonce?: number };
      gas: bigint;
      paid?: boolean;
    }[],
  ): Promise<{ hashes: Hex[]; dated: () => void }> => {
    const balances = new Map<Address, Hex>();
    const hashes: Hex[] = [];
    let dated = () => {};
    let paused = false;
    try {
      for (const { tx, gas, paid } of txs)
        if (paid) await coverGas(rpc, tx, gas, balances);
      await rpc("evm_setAutomine", [false]);
      paused = true;
      for (const { tx, gas } of txs) hashes.push(await submit(rpc, tx, gas));
      dated = await manager.dateNextBlock(true);
      await rpc("evm_mine", []);
    } catch (err) {
      for (const hash of hashes)
        await rpc("anvil_dropTransaction", [hash]).catch(() => {});
      // A rejected submission never used the operator's gas. Preserve
      // its original balance even if several calls needed funding.
      for (const [from, balance] of balances)
        await rpc("anvil_setBalance", [from, balance]);
      throw err;
    } finally {
      if (paused) {
        await rpc("evm_setAutomine", [true]).catch(() => {});
        for (const from of new Set(txs.map(({ tx }) => tx.from)))
          await rpc("anvil_stopImpersonatingAccount", [from]).catch(() => {});
      }
    }
    return { hashes, dated };
  };

  /** `kept` collects, for each other chain the composer changes, what puts
   *  it back as it was: for when the transaction does not go through, as
   *  nothing of a cross-chain call stays when it fails. */
  const composeCtx = (kept: Map<number, () => unknown>): ComposeCtx => {
    const home = forkOf(manager.active);
    const own = manager.active;
    const supported = can(own, "blocks");
    return {
      ...home,
      supports: async (capability) => can(own, capability),
      async trial(before, tx) {
        if (!supported) throw new ComposeUnsupported(mode);
        const handle = manager.active;
        if (handle.backend) {
          const undo = await handle.backend.snapshot();
          try {
            const made = await runInBackend(handle, [...before, tx]);
            return made[made.length - 1].trace;
          } finally {
            await undo();
          }
        }
        const gasLimit = await nextGasLimit(handle);
        // Each one fits its share of the block, whatever gas it came
        // with: they all land in it.
        const share = gasLimit / BigInt(before.length + 1);
        const fit = (gas?: bigint) =>
          gas === undefined || gas > share ? share : gas;
        const snapshot = await home.rpc("evm_snapshot", []);
        const restoreTrial = async () => {
          if ((await home.rpc("evm_revert", [snapshot])) !== true)
            throw new ErrorException(
              "Could not restore the fork after a trial transaction",
            );
        };
        try {
          const { hashes } = await inOneBlock(home.rpc, [
            ...(await aheadOf(home.rpc, before, tx)).map((t) => ({
              tx: t,
              gas: fit(t.gas),
              paid: true,
            })),
            // Undone with the rest: a share of the block is more gas than
            // it will be sent with, and its sender need not afford it.
            { tx, gas: fit(tx.gas), paid: true },
          ]);
          return (await home.rpc("debug_traceTransaction", [
            hashes[hashes.length - 1],
            { tracer: "callTracer" },
          ])) as CallFrame;
        } finally {
          await restoreTrial();
        }
      },
      async onFork(chainId, fn) {
        if (!supported) throw new ComposeUnsupported(mode);
        const back = manager.active.chainId;
        if (chainId === back) return fn(forkOf(manager.active));
        if (!kept.has(chainId) && !manager.active.backend) {
          const saved = manager.saved(chainId);
          kept.set(chainId, () => manager.restore(chainId, saved));
        }
        const handle = await manager.activate(chainId);
        try {
          if (!can(handle, "blocks")) throw new ComposeUnsupported(mode);
          if (!kept.has(chainId) && handle.backend)
            kept.set(chainId, await handle.backend.snapshot());
          return await fn(forkOf(handle));
        } finally {
          await manager.activate(back);
        }
      },
    };
  };

  /** Send `action` after what a composer put before it, in one block. */
  const sendComposed = async (
    before: ComposeTx[],
    tx: ComposeTx & { nonce?: number },
    ctx: ComposeCtx,
    { relayScan }: { relayScan: boolean },
  ): Promise<unknown> => {
    const handle = manager.active;
    const [nonce, balance] = await Promise.all([
      handle.publicClient.getTransactionCount({
        address: tx.from,
        blockTag: "latest",
      }),
      handle.publicClient.getBalance({ address: tx.from }),
    ]);
    checkSender(handle.chainId, tx.from, tx, { nonce: BigInt(nonce), balance });
    // A transaction through an operator's entries cannot be estimated on
    // its own: measure it with them, then add headroom.
    const trace = await ctx.trial(before, tx);
    if (trace.error) throw new RevertError("Transaction failed.", trace.output);
    if (handle.backend) {
      const made = await runInBackend(handle, [...before, tx], before.length);
      return settle(
        before,
        tx,
        made.map(({ receipt }) => receipt),
        async () => made[made.length - 1].trace,
        { relayScan },
      );
    }
    // The gas it asks for, or what it used beside them, with headroom.
    const gasLimit = await nextGasLimit(handle);
    const used = BigInt((trace as { gasUsed?: Hex }).gasUsed ?? "0x0");
    const wanted = tx.gas ?? (used * 3n) / 2n + 50_000n;
    const gas = wanted > gasLimit / 2n ? gasLimit / 2n : wanted;
    const share = (gasLimit - gas) / BigInt(Math.max(before.length, 1));
    // One that gives no fee is free, and the node charges it: what its gas
    // can cost is lent to it, and what is left taken back.
    const free =
      tx.maxFeePerGas === undefined && tx.maxPriorityFeePerGas === undefined;
    const lent = free
      ? gas * BigInt((await ctx.rpc("eth_gasPrice", [])) as Hex) * 4n
      : 0n;
    const setBalance = (value: bigint) =>
      ctx.rpc("anvil_setBalance", [tx.from, toHex(value)]);
    if (lent) await setBalance(balance + lent);
    const { hashes, dated } = await inOneBlock(ctx.rpc, [
      ...(await aheadOf(ctx.rpc, before, tx)).map((t) => ({
        tx: t,
        gas: t.gas === undefined || t.gas > share ? share : t.gas,
        paid: true,
      })),
      { tx, gas },
    ]).catch(async (error) => {
      if (lent) await setBalance(balance);
      throw error;
    });
    dated();
    const receipts = await Promise.all(
      hashes.map((hash) =>
        handle.publicClient.waitForTransactionReceipt({ hash }),
      ),
    );
    const receipt = receipts[receipts.length - 1];
    if (lent) {
      const fee = receipt.gasUsed * receipt.effectiveGasPrice;
      const now = await handle.publicClient.getBalance({ address: tx.from });
      await setBalance(now + fee - lent);
      receipt.effectiveGasPrice = 0n;
    }
    return settle(
      before,
      tx,
      receipts,
      async () =>
        (await ctx.rpc("debug_traceTransaction", [
          receipt.transactionHash,
          { tracer: "callTracer" },
        ])) as CallFrame,
      { relayScan },
    );
  };

  /** Takes note of a composed block, and fails when a transaction of it
   *  did: `traceOf` says why the last one, the script's own, failed. */
  const settle = async <
    R extends Parameters<typeof record>[2] & Parameters<typeof scanAndQueue>[0],
  >(
    before: ComposeTx[],
    tx: ComposeTx,
    receipts: R[],
    traceOf: () => Promise<CallFrame>,
    { relayScan }: { relayScan: boolean },
  ): Promise<R> => {
    const receipt = receipts[receipts.length - 1];
    for (const [i, mined] of receipts.entries())
      record({}, (before[i] ?? tx).from, mined);
    if (receipts.slice(0, -1).some((r) => r.status !== "success"))
      throw new ErrorException(
        "a transaction prepared for this one on the fork failed",
      );
    if (receipt.status === "reverted")
      throw new RevertError("Transaction failed.", (await traceOf()).output);
    if (relayScan && receipt.logs.length > 0) await scanAndQueue(receipt);
    return receipt;
  };

  /** What the loaded composers make of `action`: undefined when none of
   *  them has anything to do with it. */
  const compose = async (
    action: Action,
    { relayScan }: { relayScan: boolean },
  ): Promise<{ result: unknown } | undefined> => {
    if (!isTransactionAction(action)) return undefined;
    const composers = (await relaysOf(module)).flatMap(({ relay }) =>
      relay.compose ? [relay] : [],
    );
    if (composers.length === 0) return undefined;
    const tx: ComposeTx & { nonce?: number } = {
      from: (action.from || (await module.getConnectedAccount())) as Address,
      to: action.to,
      data: action.data,
      value: action.value,
      gas: action.gas,
      maxFeePerGas: action.maxFeePerGas,
      maxPriorityFeePerGas: action.maxPriorityFeePerGas,
      ...(action.nonce !== undefined && { nonce: Number(action.nonce) }),
    };
    const kept = new Map<number, () => unknown>();
    const ctx = composeCtx(kept);
    try {
      for (const composer of composers) {
        const before = await composer.compose!(tx, ctx);
        if (before)
          return {
            result: await sendComposed(before, tx, ctx, { relayScan }),
          };
      }
      return undefined;
    } catch (err) {
      for (const restore of kept.values()) await restore();
      throw err;
    }
  };

  /** Why a transaction sent as it is failed, when a composer knows its
   *  revert as that of one it had to prepare, and could not see before. */
  const composerReason = async (err: unknown): Promise<Error | undefined> => {
    const data = err instanceof RevertError ? err.revertData : undefined;
    if (!data) return undefined;
    for (const { relay } of await relaysOf(module)) {
      const reason = relay.explain?.(data, manager.active.chainId);
      if (reason) return new ErrorException(reason);
    }
    return undefined;
  };

  // ── Action execution ─────────────────────────────────────────────────

  const execAction = async (
    action: Action,
    how: { relayScan: boolean },
  ): Promise<unknown> => {
    const receipt = await executeOnFork(action, how);
    // Relays and impersonated claims can bypass the host interpreter.
    // Verify them before committing the delivery to the fork's history.
    if (isTransactionAction(action) && action.receiptCheck)
      checkReceiptEvents(action.receiptCheck, receipt);
    return receipt;
  };

  const executeOnFork = async (
    action: Action,
    { relayScan }: { relayScan: boolean },
  ): Promise<unknown> => {
    if (module.context.signal?.aborted) {
      throw new ErrorException("Execution cancelled");
    }
    if (isWalletAction(action)) {
      if (action.method !== "wallet_switchEthereumChain") {
        throw new ErrorException(
          `can't handle wallet action ${action.method} inside a fork command`,
        );
      }
      const target = (action.params as { chainId?: string | number }[])?.[0]
        ?.chainId;
      const dstChainId = Number(target);
      if (!Number.isInteger(dstChainId) || dstChainId <= 0) {
        throw new ErrorException(
          `invalid switch target inside fork: ${String(target)}`,
        );
      }
      await activateFork(dstChainId);
      return undefined;
    }

    if (isTerminalAction(action) && action.command === "wait") {
      // Real-time waits are simulated by warping the fork's clock instead
      // of sleeping.
      const seconds = BigInt(Number(action.args.seconds ?? 0));
      entry.say(`Moved the fork's clock ${timeText(Number(seconds))} forward`);
      for (const rpcAction of buildWaitActions(module, seconds)) {
        await execAction(rpcAction, { relayScan: false });
      }
      return undefined;
    }

    if (isSmartBatchAction(action)) {
      const { prepareSmartAccountSimulation } = await import(
        "@evmcrispr/sdk/onchain/compiler"
      );
      const transaction = await prepareSmartAccountSimulation(
        manager.active.publicClient,
        action.plan,
      );
      return execAction(transaction, { relayScan });
    }

    if (isTransactionAction(action) && action.operation === 1) {
      return execDelegatecall(action, { relayScan });
    }

    if (isBatchedAction(action)) {
      // A wallet batch is calls only: one that asks for a delegatecall
      // would otherwise run it as a call.
      if (action.actions.some((a) => a.operation === 1)) {
        throw new ErrorException(
          "a batch cannot delegatecall: only a Safe block can",
        );
      }
      // Simulate an EIP-5792 batch the way wallets fulfill it: an EIP-7702
      // delegation on the sender EOA plus a single self-call executing all
      // batched calls atomically through the delegate.
      const publicClient = manager.active.publicClient;
      const sender = action.from;
      const senderCode = await publicClient.getCode({ address: sender });
      const existingDelegate = detectDelegation(senderCode);

      if (senderCode && senderCode !== "0x" && !existingDelegate) {
        throw new ErrorException(
          `can't simulate batch from ${sender}: account has contract code that is not an EIP-7702 delegation`,
        );
      }

      if (!existingDelegate && options.established)
        throw new ProjectionError(
          `${sender} has no delegation that sends this batch in one transaction, and its wallet chooses how only when it is sent. Read what you need before the batch`,
          { reason: "unknown-route", backend: mode },
        );
      if (!existingDelegate) {
        // Seed the delegate contract on forks of chains where it isn't deployed
        const delegatorCode = await publicClient.getCode({
          address: DELEGATOR_ADDRESS,
        });
        if (!delegatorCode || delegatorCode === "0x") {
          await execAction(
            {
              type: "rpc",
              method: `${prefix}_setCode`,
              params: [DELEGATOR_ADDRESS, DELEGATOR_BYTECODE],
            },
            { relayScan: false },
          );
        }
        // Install the delegation designator on the EOA — the same code an
        // actual type-4 (EIP-7702) transaction would set.
        await execAction(
          {
            type: "rpc",
            method: `${prefix}_setCode`,
            params: [sender, delegationDesignator(DELEGATOR_ADDRESS)],
          },
          { relayScan: false },
        );
        entry.say(
          `Installed an EIP-7702 delegation to ${DELEGATOR_ADDRESS} on ${sender} to run the batch`,
        );
      }

      return execAction(
        {
          from: sender,
          to: sender,
          data: encodeBatchExecute(action.actions),
          chainId: action.chainId,
        },
        { relayScan },
      );
    }

    if (isForkAction(action)) {
      if (action.does === "addNative")
        return addNativeBalance(action.account, action.amount);
      if (action.does === "addToken")
        return addTokenBalance(action.token, action.account, action.amount);
      // A module that writes fork storage does not know the backend.
      return execAction(
        {
          type: "rpc",
          method: `${prefix}_setStorageAt`,
          params: [action.address, action.slot, action.value],
        },
        { relayScan: false },
      );
    }

    const composed = await compose(action, { relayScan });
    if (composed) return composed.result;
    if (isTransactionAction(action) && action.readOnly)
      return checkReadOnlyAssertion(manager.active.publicClient, action);

    const backend = manager.active.backend;
    if (backend) {
      let resolved = action;
      if (isTransactionAction(resolved) && !resolved.from) {
        resolved = { ...resolved, from: await module.getConnectedAccount() };
      }
      const receipt = await backend
        .handleAction(resolved)
        .catch(async (err) => {
          // It is in a block all the same: what it used counts, once.
          if (err instanceof IncludedRevert)
            record(resolved, err.receipt.from, err.receipt);
          throw (await composerReason(err)) ?? err;
        });
      if (receipt) record(resolved, receipt.from, receipt);
      if (relayScan && receipt?.logs?.length) {
        await scanAndQueue(receipt);
      }
      return receipt;
    }

    if (isRpcAction(action)) {
      if (action.method === "evm_increaseTime")
        if (manager.advance(BigInt(action.params[0] as Hex))) return undefined;
      if (action.method === "eth_sendRawTransaction") {
        // A node would keep one that is not next, and mine it some day.
        const signed = (await rawTransactionAction(action.params[0])).action;
        const { publicClient, chainId } = manager.active;
        const from = signed.from as Address;
        const nonce = await publicClient.getTransactionCount({
          address: from,
          blockTag: "latest",
        });
        checkSender(chainId, from, signed, { nonce: BigInt(nonce) });
      }
      const dated =
        action.method.endsWith("_mine") ||
        action.method === "eth_sendRawTransaction"
          ? await manager.dateNextBlock(!action.method.endsWith("_mine"))
          : undefined;
      const result = await manager.active.walletClient!.request({
        method: action.method as any,
        params: action.params as any,
      });
      // The hash of a signed transaction, which the sender waits for.
      if (action.method === "eth_sendRawTransaction") {
        const receipt =
          await manager.active.publicClient.waitForTransactionReceipt({
            hash: result as Hex,
          });
        dated?.();
        record(action, receipt.from, receipt);
        return result;
      }
      dated?.();
    } else if (isTransactionAction(action)) {
      const sender = action.from || (await module.getConnectedAccount());

      const mined = await sendToNode(
        manager,
        action,
        getAddress(sender),
        (error) =>
          // Some Anvil builds dispatch ArbSys as a native precompile
          // even after setCode. Sending then hides the estimate failure
          // behind a misleading insufficient-funds error.
          mode === "anvil" &&
          needsArbSys(manager.active.chainId, mode) &&
          action.to?.toLowerCase() === ARB_SYS &&
          error instanceof Error &&
          /\bPrecompileError\b/.test(error.message)
            ? new ErrorException(
                "This Anvil build rejected the simulated ArbSys call. Use sim:fork --using revm or --using ethereumjs for Arbitrum withdrawals.",
              )
            : undefined,
      );
      const { receipt } = mined;
      record(action, receipt.from, receipt);
      if (receipt.status === "reverted")
        throw nodeRevert(mined, "Transaction failed.");
      if (relayScan && receipt.logs.length > 0) await scanAndQueue(receipt);
      return receipt;
    }
    // Terminal actions (and rpc actions, handled above) produce no result.
    return undefined;
  };

  const act: SimulationSession["act"] = async (chainId, prepare) => {
    await start();
    await looking?.close();
    const back = manager.active.chainId;
    const client = await module.getClient();
    try {
      const { publicClient } = await manager.activate(chainId);
      context.setClient(publicClient);
      await prepareFork(chainId);
      const receipts: unknown[] = [];
      // What others do is no work of a relay, and no suggestion.
      for (const action of await prepare())
        receipts.push(await execAction(action, { relayScan: false }));
      changed = true;
      return receipts;
    } finally {
      await manager.activate(back);
      context.setClient(client);
    }
  };

  const attempt: SimulationSession["attempt"] = async (run) => {
    await start();
    await looking?.close();
    const undo = await manager.snapshot();
    const undoOffchain = context.offchain.checkpoint();
    const chains = structuredClone(scope.chains);
    changed = true;
    try {
      return await run((action) => execAction(action, { relayScan: false }));
    } catch (err) {
      await undo();
      undoOffchain();
      scope.chains = chains;
      throw err;
    }
  };

  const setCode = (address: Address, code: `0x${string}`) =>
    execAction(
      { type: "rpc", method: `${prefix}_setCode`, params: [address, code] },
      { relayScan: false },
    );

  // Claims can be wrapped in another transaction. Keep the stand-in
  // available until the destination event confirms delivery, restoring
  // the fork's own code after each transaction, including reverts.
  const withStandIns = async (action: Action) => {
    if (
      !relay.standIns.size ||
      !(
        isTransactionAction(action) ||
        isBatchedAction(action) ||
        isSmartBatchAction(action)
      )
    )
      return execAction(action, { relayScan: true });
    const { chainId, publicClient } = manager.active;
    const restore = new Map<Address, Hex>();
    const balances = new Map<Address, bigint>();
    const setBalance = (address: Address, value: bigint) =>
      execAction(
        {
          type: "rpc",
          method: `${prefix}_setBalance`,
          params: [address, toHex(value)],
        },
        { relayScan: false },
      );
    try {
      for (const [delivery, contracts] of relay.standIns) {
        if (delivery.dstChainId !== chainId) continue;
        for (const { address, code, shadow, balance } of contracts) {
          if (restore.has(address)) continue;
          const own = (await publicClient.getCode({ address })) ?? "0x";
          if (shadow) {
            restore.set(
              shadow,
              (await publicClient.getCode({ address: shadow })) ?? "0x",
            );
            await setCode(shadow, own);
          }
          restore.set(address, own);
          await setCode(address, code);
          if (balance !== undefined) {
            balances.set(address, await publicClient.getBalance({ address }));
            await setBalance(address, balance);
          }
        }
      }
      return await execAction(action, { relayScan: true });
    } finally {
      for (const [address, code] of [...restore].reverse())
        await setCode(address, code);
      for (const [address, balance] of balances)
        await setBalance(address, balance);
    }
  };

  /** A delegatecall from the sender, through `delegatecallStub` (see
   *  lib/delegatecall.ts): the sender's code is swapped for the stub
   *  for one self-call and put back whatever that call does. */
  const execDelegatecall = async (
    action: TransactionAction,
    { relayScan }: { relayScan: boolean },
  ): Promise<unknown> => {
    if (!action.to) {
      throw new ErrorException("a delegatecall needs a target");
    }
    if (action.value) {
      throw new ErrorException("a delegatecall cannot send value");
    }
    const sender = (action.from ||
      (await module.getConnectedAccount())) as Address;
    const { publicClient } = manager.active;
    const own = await publicClient.getCode({ address: sender });
    if (!own || own === "0x") {
      throw new ErrorException(
        `can't delegatecall from ${sender}: only a contract account (a Safe) can`,
      );
    }
    // The usual parking address can itself be the library or hold code
    // reached by a callback. Never replace that code, even temporarily.
    let shadow = DELEGATECALL_SHADOW;
    for (let attempt = 0; ; attempt++) {
      if (attempt === 8)
        throw new ErrorException("no free address for the delegatecall stub");
      if (shadow.toLowerCase() !== action.to.toLowerCase()) {
        const code = await publicClient.getCode({ address: shadow });
        if (!code || code === "0x") break;
      }
      shadow = slice(keccak256(shadow), 12);
    }
    await setCode(shadow, own);
    try {
      await setCode(sender, delegatecallStub(shadow));
      const { operation: _, ...call } = action;
      return await execAction(
        {
          ...call,
          from: sender,
          to: sender,
          data: delegatecallData(action.to, action.data),
        },
        { relayScan },
      );
    } finally {
      try {
        await setCode(sender, own);
      } finally {
        await setCode(shadow, "0x");
      }
    }
  };

  /** The transaction that is being looked at from inside, if any. */
  let looking: OpenCalls | undefined;
  const openCalls = async (
    sender: Address,
    to?: Address,
  ): Promise<OpenCalls> => {
    await start();
    await looking?.close();
    const { chainId } = manager.active;
    const inside = await manager.inProcess();
    if (!inside.simContext)
      throw new ProjectionError(
        `${mode} runs whole transactions only, so what a batch that is being built leaves cannot be read. Simulate with revm, or read what you need before the batch`,
        { reason: "missing-capability", backend: mode, chainId },
      );
    const sim = inside.simContext({ from: sender, to });
    const { request } = inside.transport({ retryCount: 0 });
    let over = false;
    let depth = 0;
    const down = async () => {
      await sim.checkpoint();
      depth++;
    };
    const up = async () => {
      depth--;
      await sim.revert();
    };
    const view: OpenCalls = {
      get over() {
        return over;
      },
      async call(from, action) {
        if (!action.to)
          throw new ProjectionError(
            "a contract deployed in a batch cannot be followed before the batch is sent",
            { reason: "missing-capability", backend: mode, chainId },
            action,
          );
        // Another chain answers it once the whole batch is composed.
        if (action.crossChain && !isAddressEqual(action.to, CORE_ADDRESS))
          throw new ProjectionError(
            "a call to another chain is made once the batch is complete, so what it leaves cannot be read before",
            { reason: "missing-capability", backend: mode, chainId },
            action,
          );
        await down();
        // An assertion leaves nothing to read.
        if (action.crossChain) return;
        const result = await sim.call({
          ...(action.operation === 1
            ? { caller: sender, to: from, codeAddress: action.to }
            : { caller: from, to: action.to }),
          data: action.data ?? "0x",
          value: action.value ?? 0n,
          gas: INNER_GAS,
          isStatic: false,
        });
        if (result.success) return;
        await up();
        throw new RevertError(
          result.error ?? "reverted",
          result.returnData === "0x" ? undefined : result.returnData,
        );
      },
      async undo(calls) {
        for (let i = 0; i < calls; i++) await up();
      },
      async request(args) {
        const [call, , overrides] = (args.params ?? []) as [
          { from?: Address; to?: Address; data?: Hex; value?: Hex; gas?: Hex },
          unknown,
          unknown,
        ];
        // Any other read asks for what is stored, and the fork answers it as
        // the transaction has it so far.
        if (args.method !== "eth_call" || !call.to || overrides)
          return request(args as never);
        await down();
        try {
          const result = await sim.call({
            caller: call.from ?? zeroAddress,
            to: call.to,
            data: call.data ?? "0x",
            value: BigInt(call.value ?? 0),
            gas: BigInt(call.gas ?? INNER_GAS),
            isStatic: false,
          });
          if (result.success) return result.returnData;
          throw new RevertError(
            result.error ?? "execution reverted",
            result.returnData === "0x" ? undefined : result.returnData,
          );
        } finally {
          await up();
        }
      },
      async close() {
        if (over) return;
        over = true;
        if (looking === view) looking = undefined;
        while (depth) await up();
      },
    };
    await down();
    looking = view;
    return view;
  };

  const execute = async (action: Action): Promise<unknown> => {
    await looking?.close();
    if (!isWalletAction(action)) await start();
    const sends =
      isTransactionAction(action) ||
      isBatchedAction(action) ||
      isSmartBatchAction(action);
    if (started && !isWalletAction(action)) changed = true;
    const run = sends ? await runOf(manager.active.chainId) : undefined;
    const after = afterClaim.get(action);
    afterClaim.delete(action);
    const receipt = await withStandIns(action).finally(async () => {
      for (const undone of after?.undo ?? [])
        await execAction(undone, { relayScan: false });
    });
    if (after && !relay.confirmations.has(after.delivery))
      markDelivered(after.delivery);
    if (!suggest || !run) return receipt;

    const r = (receipt ?? {}) as {
      balanceChanges?: BalanceChange[];
      transactionHash?: Hex;
      logs?: ReceiptLog[];
    };
    if (run.executor && receipt && !run.untraced) {
      let changes = r.balanceChanges;
      if (!changes && r.transactionHash) {
        const client = manager.active.publicClient;
        run.miner ??= client
          .getBlock()
          .then((b) => b.miner)
          .catch(() => undefined);
        changes = await tracedBalanceChanges(
          client,
          r.transactionHash,
          await run.miner,
        );
      }
      if (changes) foldBalanceChanges(run.nativeChanges, changes);
      else
        run.untraced = `Suggested assertions need every transaction's balance changes, and the ${mode} node did not answer debug_traceTransaction with the prestate tracer. Simulate with ethereumjs, revm, anvil or hardhat to get them.`;
    }
    if (r.logs?.length) run.logs.push(...r.logs);
    // What a delegatecall may have changed in its account emits nothing, so
    // the suggestions are told it happened.
    if (isTransactionAction(action) && action.operation === 1 && action.to)
      run.logs.push(
        delegatecallSuggestionLog(
          (action.from || (await module.getConnectedAccount())) as Address,
          action.to,
        ),
      );
    return receipt;
  };

  /** What can be asserted of each chain, as the scope leaves it. */
  const suggestAll = async (): Promise<void> => {
    if (!suggest) return;
    const back = manager?.active.chainId;
    const client = await module.getClient();
    for (const [chainId, run] of runs) {
      const chain = scope.chains[chainId];
      if (!chain) continue;
      chain.suggestions = [];
      try {
        if (run.untraced) throw new SuggestionsError(run.untraced);
        if (!run.executor) continue;
        const { publicClient } = await manager.activate(chainId);
        context.setClient(publicClient);
        // Only what the guarded account pays for itself lowers its floor.
        const gas = { used: 0n, paid: 0n };
        for (const t of chain.transactions)
          if (isAddressEqual(t.payer, run.executor)) {
            gas.paid += t.gas.paid;
            if (!t.noGas) gas.used += t.gas.used;
          }
        const { suggestFromRun } = await import("./suggest");
        const found = await suggestFromRun(module, {
          client: publicClient,
          chainId,
          logs: run.logs,
          executor: run.executor,
          payer: run.payer,
          nativeBefore: run.nativeBefore,
          nativeChanges: run.nativeChanges,
          gas,
          tolerance: suggest.tolerance,
          exact: suggest.exact,
        });
        chain.suggestions = found.suggestions;
        if (found.truncated) chain.suggestionsTruncated = true;
      } catch (err) {
        // The run succeeded; that it could not be read back for suggestions
        // does not change that, but suggestions without their guarantees
        // are not given: the chain says why instead.
        chain.suggestionsError =
          err instanceof SuggestionsError
            ? err.message
            : `Suggested assertions could not be read back from the run: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    if (back !== undefined) await manager.activate(back);
    context.setClient(client);
  };

  /** Tasks somebody else would have gone on with. */
  const openTasks = (): Promise<PendingTask[]> =>
    Promise.all(
      simulatedTasks(context.offchain)
        .filter(({ task, outcome }) => !outcome && !task.kind.relayed)
        .map(
          async ({ task }): Promise<PendingTask> => ({
            title: await detailOf(task, task.title),
            detail: `Nothing happened to the ${task.kind.noun}`,
            state: "pending",
            chainId: task.chainId,
          }),
        ),
    );
  const transfersLeft = (): PendingTask[] =>
    relay.pending.map((delivery) => {
      const destination = chainLabel(delivery.dstChainId);
      const claimable = relay.claimable.has(delivery);
      return {
        title: `${delivery.relay.name ?? delivery.relay.id} transfer from ${chainLabel(delivery.srcChainId)} to ${destination}`,
        detail: `${claimable ? "To be claimed on" : "On its way to"} ${destination}`,
        state: claimable ? "claimable" : "pending",
        chainId: delivery.dstChainId,
      };
    });

  // Nonces reserved for CREATE deployments belong to one side of the fork:
  // those queued before it have not happened on it, and those made on it
  // never happen outside, where they would shift every later address.
  const { nonces } = module;
  const outerNonces = { ...nonces };
  const setNonces = (next: Record<string, number>) => {
    for (const key of Object.keys(nonces)) delete nonces[key];
    Object.assign(nonces, next);
  };
  const restoreOffchain = context.offchain.checkpoint();
  const endBoxes = context.simulationBoxes?.();

  const putBack = async (): Promise<void> => {
    context.simulation = parent;
    // Simulated off-chain effects (recorded by commands that skipped a real
    // API write) must not outlive the scope.
    restoreOffchain();
    setNonces(outerNonces);
    try {
      // Entries opened in the scope follow simulated actions: they end with
      // it, not with the script.
      await endBoxes?.("Simulation ended");
      if (undo) await undo();
      else if (started) await parent?.forks()?.reload();
    } finally {
      // Without a scope around it, the client is rebuilt from the
      // configured transports for the chain the script was on.
      if (previousClient) context.setClient(previousClient);
      else context.switchChainId(previousChainId);
      context.setConnectedAccount(previousAccount);
    }
  };

  const session: Scope = {
    mode,
    scope,
    relay,
    auth,
    pin: {
      chainId: from.shared
        ? parent?.pin.chainId
        : lazy
          ? options.chainId
          : startChainId,
      blockNumber: from.apart ? parent?.pin.blockNumber : from.blockNumber,
    },
    forks: () => started,
    changed: () => changed,
    transfers,
    async supports(capability) {
      await start();
      return can(manager.active, capability);
    },
    openCalls,
    act,
    attempt,
    async visitFork(chainId, fn) {
      if (!started) return fn();
      const back = manager.active.chainId;
      if (chainId !== back && !manager.visited(chainId)) return fn();
      const { publicClient } = await manager.activate(chainId);
      context.setClient(publicClient);
      try {
        return await fn();
      } finally {
        await manager.activate(back);
      }
    },
  };

  parent?.scope.forks.push(scope);
  context.simulation = session;
  setNonces({});
  try {
    if (options.from) context.setConnectedAccount(options.from);
    if (lazy) context.setClient(clientToCome(startChainId));
    else await start();
  } catch (err) {
    scope.error = err instanceof Error ? err.message : String(err);
    await putBack();
    throw err;
  }

  return {
    mode,
    execute,
    async close(failure) {
      await looking?.close();
      const error = failure?.error;
      // `exit` and a loop's `break` are ways of ending well.
      const failed = failure && !(error instanceof ControlFlowSignal);
      try {
        const open = await openTasks();
        scope.pendingTasks = [...open, ...transfersLeft()];
        scope.success = !failed;
        if (failed) {
          scope.error = error instanceof Error ? error.message : String(error);
          entry?.stopped(error, transfersLeft());
        } else {
          await suggestAll();
          entry?.ended(transfersLeft(), open);
        }
      } finally {
        await putBack();
      }
      return scope;
    },
  };
}
