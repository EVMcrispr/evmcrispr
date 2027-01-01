import type {
  BlockExpressionNode,
  CommandExpressionNode,
} from "@evmcrispr/sdk";
import {
  BindingsManager,
  chainLabel,
  ErrorException,
  ProjectionError,
  resolveChain,
  resolveChainNode,
  synthesizeChain,
  trackChainAssignment,
} from "@evmcrispr/sdk";
import {
  type Chain,
  createPublicClient,
  createWalletClient,
  http,
  numberToHex,
  type PublicClient,
  type Transport,
  toFunctionSelector,
  type WalletClient,
} from "viem";
import type Sim from "..";
import type { SimMode } from "..";
import { ARB_SYS, needsArbSys } from "./arb-sys";
import type { SimBackend } from "./backend";
import { intervalOf } from "./history";
import { rpcPrefix } from "./modes";

/** The anvil (or Hardhat node) a local fork swaps, unless the chain's own
 *  RPC is a local anvil: the one on 8545, or on EVMCRISPR_ANVIL_PORT where a
 *  process sets it (a test run on its own port must never swap another's). */
const anvilPortEnv =
  typeof process !== "undefined"
    ? Number(process.env?.EVMCRISPR_ANVIL_PORT)
    : Number.NaN;
/** The URL the local anvil serving `chainId` forks, where the process that
 *  started it says so (EVMCRISPR_FORK_URL_<id>): anvil from 1.9 on redacts
 *  it in `anvil_nodeInfo`, and a fork that leaves that chain needs it to
 *  come back. */
function declaredForkUrl(chainId: number): string | undefined {
  if (typeof process === "undefined") return undefined;
  return completeUrl(process.env?.[`EVMCRISPR_FORK_URL_${chainId}`]);
}

export const LOCAL_RPC = `http://localhost:${
  Number.isInteger(anvilPortEnv) && anvilPortEnv > 0 ? anvilPortEnv : 8545
}`;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The anvil a `--using anvil` fork swaps: the one the script's chain
 *  already reads from when that is a local anvil (a test runner's, on its
 *  own port), else the default one on 8545. A local node that is not an
 *  anvil (a devnet) stays the default's upstream, as before. */
export async function localNodeUrl(
  url: string | undefined,
  isAnvil: (url: string) => Promise<boolean>,
): Promise<string> {
  if (!url) return LOCAL_RPC;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return LOCAL_RPC;
  }
  return LOOPBACK.has(host) && (await isAnvil(url)) ? url : LOCAL_RPC;
}

/** `url` when it names more than a host: anvil after 1.5 reports the URL
 *  it forks redacted to its origin, which forks nothing. */
function completeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const { pathname, search } = new URL(url);
    return pathname !== "/" || search ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `url` answers as an anvil (`anvil_nodeInfo`). */
async function answersAsAnvil(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "anvil_nodeInfo",
        params: [],
      }),
      signal: AbortSignal.timeout(5_000),
    });
    const body = (await res.json()) as { result?: unknown };
    return res.ok && typeof body.result === "object" && body.result !== null;
  } catch {
    return false;
  }
}

/** Transport for a fork node's RPC. A cold fork serves its first calls
 *  only after pulling every touched account and slot from the upstream
 *  RPC, which on a fresh node (or a loaded CI runner) outlives viem's
 *  default 10s request timeout — the node isn't dead, it's fetching. */
const forkTransport = (url: string) => http(url, { timeout: 60_000 });

/**
 * A node asks the chain it forks for a hash it does not know, and that chain
 * goes on after the fork was made: what it finds there is no part of the
 * fork's. The block at that height says which it is.
 */
export const ownHistory =
  (inner: Transport): Transport =>
  (options) => {
    const transport = inner(options);
    const request = transport.request as (args: {
      method: string;
      params?: unknown;
    }) => Promise<any>;
    return {
      ...transport,
      async request(args: { method: string; params?: unknown }) {
        const found = await request(args);
        const [number, hash] =
          args.method === "eth_getBlockByHash"
            ? [found?.number, found?.hash]
            : args.method === "eth_getTransactionByHash" ||
                args.method === "eth_getTransactionReceipt"
              ? [found?.blockNumber, found?.blockHash]
              : [];
        if (!number || !hash) return found;
        const block = await request({
          method: "eth_getBlockByNumber",
          params: [number, false],
        });
        return block?.hash === hash ? found : null;
      },
    } as ReturnType<Transport>;
  };

/** How often to poll a local fork node (for a receipt, the block number).
 *  viem derives it from the chain's block time (2.5s on Gnosis), but a local
 *  node mines on demand. Anvil >= 1.8 answers `eth_sendTransaction` before
 *  the block is mined (it first runs the beacon-root and request system
 *  calls, reading their slots from the upstream), so the first receipt poll
 *  misses and the next one would come a whole block time later. */
const LOCAL_POLLING_MS = 100;

/** The ids a local node is given to tell it from the chain it forks. */
const LOCAL_CHAIN_IDS = [1337, 31337];

/** What the node a fork is about to reset was started with, when it is on
 *  the chain it was started on. An earlier simulation may have left it on
 *  another, with that one's id and gas limit. */
async function startedWith(
  client: PublicClient,
  chainId: number,
): Promise<LocalNodeChainState["started"]> {
  const id = await client.getChainId();
  if (id !== chainId && !LOCAL_CHAIN_IDS.includes(id)) return undefined;
  const { gasLimit } = await client.getBlock({ blockTag: "pending" });
  return { chainId: id, gasLimit };
}

/** Anvil's reset changes the chain's state and nothing else: the next block
 *  would keep the chain id, base fee and gas limit of the chain it was on. */
async function followChain(
  handle: ForkHandle,
  started: LocalNodeChainState["started"],
): Promise<void> {
  const set = (method: string, value: unknown) =>
    handle.walletClient!.request({
      method: method as any,
      params: [value] as any,
    });
  const block = await handle.publicClient.getBlock();
  await set("anvil_setChainId", started?.chainId ?? handle.chainId);
  await set(
    "anvil_setNextBlockBaseFeePerGas",
    numberToHex(block.baseFeePerGas ?? 0n),
  );
  await set(
    "evm_setBlockGasLimit",
    numberToHex(started?.gasLimit ?? block.gasLimit),
  );
}

/** Loose equality for RPC URLs that should be treated as the same node. */
export function isSameLocalRpc(a: string, b: string): boolean {
  const normalize = (u: string) =>
    u.toLowerCase().replace(/\/+$/, "").replace("://localhost", "://127.0.0.1");
  return normalize(a) === normalize(b);
}

function chainForId(chainId: number): Chain {
  return resolveChain(chainId) ?? synthesizeChain(chainId);
}

/**
 * Statically collect the chain ids of literal `switch` targets inside a fork
 * block (recursing into nested blocks). Used by tenderly-multichain, whose
 * environments API requires every network at creation time.
 */
export function collectSwitchTargets(
  body: BlockExpressionNode["body"],
): number[] {
  const targets = new Set<number>();
  const bindings = new BindingsManager();

  const visitCommand = (cmd: CommandExpressionNode) => {
    trackChainAssignment(cmd, bindings);
    if (cmd.name === "switch" && (cmd.module ?? "std") === "std") {
      const id = resolveChainNode(cmd.args[0], bindings);
      if (id !== undefined) targets.add(id);
    }
    for (const arg of cmd.args) {
      const block = arg as Partial<BlockExpressionNode>;
      if (block?.type === "BlockExpression" && Array.isArray(block.body)) {
        block.body.forEach(visitCommand);
      }
    }
  };

  body.forEach(visitCommand);
  return [...targets];
}

interface VirtualNetwork {
  network_id?: number | string;
  chain_id?: number | string;
  fork_config?: { network_id?: number | string };
  admin_rpc_url?: string;
  rpcs?: { name?: string; url?: string }[];
}

function networkId(network: VirtualNetwork) {
  return (
    network?.network_id ?? network?.fork_config?.network_id ?? network?.chain_id
  );
}

/** Never let a missing fork URL select the chain's default RPC. */
function tenderlyRpc(
  network: VirtualNetwork | undefined,
  chainId: number,
): string {
  const rpcs = Array.isArray(network?.rpcs) ? network.rpcs : [];
  const url =
    network?.admin_rpc_url ||
    rpcs.find((r) => /admin/i.test(r?.name ?? ""))?.url ||
    rpcs[0]?.url;
  if (
    typeof url !== "string" ||
    !URL.canParse(url) ||
    !/^https?:\/\//i.test(url)
  )
    throw new ErrorException(
      `Tenderly returned no RPC for ${chainLabel(chainId)}`,
    );
  return url;
}

export interface TenderlyAuth {
  user: string;
  project: string;
  accessKey: string;
}

export interface ForkHandle {
  chainId: number;
  chain: Chain;
  publicClient: PublicClient;
  /** Present when the node mines transactions. */
  walletClient?: WalletClient;
  /** Present for in-process execution and eth_simulateV1. */
  backend?: SimBackend;
}

export interface ForkManagerOptions {
  /** Block-number pin for the INITIAL chain; secondary forks use latest. */
  blockNumber?: number;
  /** The block of each chain where no other is given. */
  base?(chainId: number): Promise<number>;
  auth?: TenderlyAuth;
  /** tenderly-multichain: extra networks to attach at creation. */
  multichainTargets?: number[];
}

/** Per-chain saved state for the anvil/hardhat single-node network swap. */
interface LocalNodeChainState {
  upstreamRpcUrl?: string;
  /** The chain's RPC is the node itself: its upstream is the one the node
   *  was started on, which a reset keeps when it names no URL. */
  ownFork?: boolean;
  forkBlockNumber?: bigint;
  /** Replay history survives a chain switch independently of the node. */
  replay?: ForkHandle;
  /** What the node itself was started with, for the chain it forks: an id
   *  or a gas limit of its own is kept. */
  started?: { chainId?: number; gasLimit?: bigint };
  stateBlob?: `0x${string}`;
  /** A `wait` moved its clock. */
  warped: boolean;
  /** Milliseconds the chain's clock is ahead of its last block. */
  ahead: bigint;
  /** The base fee of the forked block, which every fee is held to. */
  baseFee: bigint;
}

/** A chain's state as `ForkManager.saved` keeps it. */
export interface SavedChain {
  stateBlob?: `0x${string}`;
  /** A `wait` moved its clock. */
  warped: boolean;
  ahead?: bigint;
}

/**
 * Tracks one fork per chain inside a `sim:fork` block and switches between
 * them. ethereumjs and tenderly keep concurrent forks (pointer swap);
 * anvil/hardhat share a single local node, so switching dumps the current
 * chain's state and re-forks the node, restoring saved state when a chain
 * is revisited.
 */
export class ForkManager {
  readonly mode: SimMode;
  #module: Sim;
  #opts: ForkManagerOptions;
  #handles = new Map<number, ForkHandle>();
  #active!: ForkHandle;
  #local = new Map<number, LocalNodeChainState>();
  /** The node an anvil/hardhat fork swaps, chosen on its first visit. */
  #node?: string;
  /** Whether that node still forks the upstream it was started on: true
   *  until a reset points it at another chain's. */
  #nodeOnOwnFork = true;
  #tenderlyLinks: string[] = [];

  constructor(module: Sim, mode: SimMode, opts: ForkManagerOptions = {}) {
    this.#module = module;
    this.mode = mode;
    this.#opts = opts;
  }

  /** The chains whose fork was given what the real node has built in. */
  prepared = new Set<number>();

  get active(): ForkHandle {
    return this.#active;
  }

  get tenderlyLinks(): string[] {
    return this.#tenderlyLinks;
  }

  /** A client the script reads a fork with. */
  #reader(config: {
    chain: Chain;
    transport: Transport;
    pollingInterval?: number;
  }): PublicClient {
    return createPublicClient({
      ...config,
      transport:
        this.#module.context.watchReads?.(config.transport) ?? config.transport,
    }) as PublicClient;
  }

  async init(chainId: number): Promise<ForkHandle> {
    switch (this.mode) {
      case "ethereumjs":
      case "revm":
      case "rpc":
        this.#active = await this.#createInProcess(
          chainId,
          this.#opts.blockNumber,
        );
        break;
      case "tenderly":
        this.#active = await this.#createTenderlyVnet(
          chainId,
          this.#opts.blockNumber,
        );
        break;
      case "tenderly-multichain":
        this.#active = await this.#createTenderlyEnvironment(chainId);
        break;
      default:
        this.#active = await this.#localNodeActivate(
          chainId,
          this.#opts.blockNumber,
        );
        // The local node keeps its own handle for resets, even during replay.
        return this.#active;
    }
    this.#handles.set(chainId, this.#active);
    return this.#active;
  }

  /** Whether a scope can fork a chain at a block of its own, among the forks
   *  it shares. */
  get startsAnywhere(): boolean {
    return ["ethereumjs", "revm", "rpc", "tenderly"].includes(this.mode);
  }

  /** Drops the fork of a chain: the next visit makes another. */
  forget(chainId: number): void {
    if (this.#active.chainId !== chainId) this.#handles.delete(chainId);
  }

  /** `blockNumber` is for a chain it has not been on. */
  async activate(chainId: number, blockNumber?: number): Promise<ForkHandle> {
    if (this.#active.chainId === chainId) return this.#active;

    if (this.mode === "anvil" || this.mode === "hardhat") {
      await this.#localNodeSaveActive();
      this.#active = await this.#localNodeActivate(chainId);
      return this.#active;
    }

    let handle = this.#handles.get(chainId);
    if (!handle) {
      if (this.mode === "tenderly-multichain") {
        throw new ErrorException(
          `${chainLabel(chainId)} is not part of the multichain Virtual Environment. ` +
            `Only literal switch targets inside the fork block are attached at ` +
            `creation — use a literal chain name/id in the switch command.`,
        );
      }
      handle =
        this.mode === "ethereumjs" ||
        this.mode === "revm" ||
        this.mode === "rpc"
          ? await this.#createInProcess(chainId, blockNumber)
          : await this.#createTenderlyVnet(chainId, blockNumber);
      await this.#born(handle);
      this.#handles.set(chainId, handle);
    }
    this.#active = handle;
    return handle;
  }

  /** The latest block of a fork, or undefined where it has not been. */
  async headOf(chainId: number): Promise<number | undefined> {
    if (this.#active.chainId !== chainId && !this.#handles.has(chainId))
      return undefined;
    const back = this.#active.chainId;
    const { publicClient } = await this.activate(chainId);
    try {
      return Number(await publicClient.getBlockNumber({ cacheTime: 0 }));
    } finally {
      await this.activate(back);
    }
  }

  /** What puts each fork back to where a snapshot found it, for every
   *  snapshot still open. */
  #snapshots: (() => Promise<void>)[][] = [];

  /**
   * Keeps every fork as it is now, and gives what puts them all back, and
   * the chain they were on. A fork made later goes back to its base.
   */
  async snapshot(): Promise<() => Promise<void>> {
    const back = this.#active.chainId;
    const prepared = new Set(this.prepared);
    const undo: (() => Promise<void>)[] = [];
    if (this.mode === "anvil" || this.mode === "hardhat")
      undo.push(await this.#localSnapshot());
    else
      for (const handle of this.#handles.values())
        undo.push(await this.#handleSnapshot(handle));
    const depth = this.#snapshots.push(undo) - 1;
    return async () => {
      this.#snapshots.length = depth;
      this.prepared = prepared;
      for (const one of undo.reverse()) await one();
      if (this.mode !== "anvil" && this.mode !== "hardhat")
        await this.activate(back);
    };
  }

  /** A fork made while snapshots are open is part of each of them. */
  async #born(handle: ForkHandle): Promise<ForkHandle> {
    for (const undo of this.#snapshots)
      undo.push(await this.#handleSnapshot(handle));
    return handle;
  }

  async #handleSnapshot({
    backend,
    walletClient,
    chainId,
  }: ForkHandle): Promise<() => Promise<void>> {
    if (backend) return backend.snapshot();
    const rpc = (method: string, params: unknown[]) =>
      walletClient!.request({ method: method as any, params: params as any });
    const id = await rpc("evm_snapshot", []).catch((err: Error) => {
      throw new ErrorException(
        `a fork inside another needs the ${this.mode} node to take a snapshot of ${chainLabel(chainId)}: ${err.message}`,
      );
    });
    return async () => {
      if ((await rpc("evm_revert", [id])) !== true)
        throw new ErrorException(
          `Could not put the fork of ${chainLabel(chainId)} back`,
        );
    };
  }

  /** Counts the resets of the local node: each one drops its snapshots. */
  #resets = 0;

  /** The single node holds one chain at a time: its own snapshot is exact
   *  while it stays there, and the dumped states bring the chains back
   *  once it left. */
  async #localSnapshot(): Promise<() => Promise<void>> {
    const { chainId } = this.#active;
    const undo = await this.#handleSnapshot(this.#active);
    const resets = this.#resets;
    // Only Anvil can go to another chain.
    if (this.mode === "anvil") await this.#localNodeSaveActive();
    const local = new Map(
      [...this.#local].map(([id, state]) => [id, { ...state }]),
    );
    const replays: (() => Promise<void>)[] = [];
    for (const [id, { replay }] of local)
      if (replay?.backend && id !== chainId)
        replays.push(await replay.backend.snapshot());
    return async () => {
      for (const one of replays) await one();
      if (this.#resets === resets) {
        await undo();
        this.#local = local;
        return;
      }
      // A chain first visited inside keeps the block it was forked at.
      for (const [id, { forkBlockNumber, ...state }] of this.#local)
        if (!local.has(id))
          local.set(id, {
            ...state,
            forkBlockNumber,
            stateBlob: undefined,
            replay: undefined,
            warped: false,
            ahead: 0n,
          });
      this.#local = local;
      if (local.get(chainId)?.replay) await undo();
      this.#active = await this.#localNodeActivate(chainId);
    };
  }

  /** Forks the local node again: another scope used it for its own. */
  async reload(): Promise<void> {
    if (this.mode !== "anvil" && this.mode !== "hardhat") return;
    const { chainId } = this.#active;
    this.#active = await this.#localNodeActivate(chainId);
  }

  /** Whether the simulation has been to `chainId`: before that, its state
   *  is the chain's own. */
  visited(chainId: number): boolean {
    return this.#handles.has(chainId);
  }

  /** What the node would load for `chainId` when it comes back to it: to
   *  hand to `restore`. Only for a chain the node is not on. */
  saved(chainId: number): SavedChain {
    if (chainId === this.#active.chainId)
      throw new ErrorException("the fork it is on has no saved state");
    const state = this.#local.get(chainId);
    // A chain not visited yet comes back as it is upstream.
    return state
      ? {
          stateBlob: state.stateBlob,
          warped: state.warped,
          ahead: state.ahead,
        }
      : { warped: false };
  }

  /** Put back what `saved` returned, for a chain the node is not on. */
  restore(chainId: number, saved: SavedChain): void {
    if (chainId === this.#active.chainId)
      throw new ErrorException("the fork it is on cannot be restored");
    const state = this.#local.get(chainId);
    if (!state) return;
    state.stateBlob = saved.stateBlob;
    state.warped = saved.warped;
    state.ahead = saved.ahead ?? 0n;
  }

  /** The state of the local node's chain, when its blocks are made here. */
  get #localNow(): LocalNodeChainState | undefined {
    return this.#active.backend
      ? undefined
      : this.#local.get(this.#active.chainId);
  }

  /** The base fee of the block a local fork is of. */
  get baseFee(): bigint {
    return this.#localNow?.baseFee ?? 0n;
  }

  /** Moves the clock of the local node's chain, for the blocks after this
   *  one. False where the clock is not kept here. */
  advance(seconds: bigint): boolean {
    const state = this.#localNow;
    if (!state) return false;
    state.ahead += seconds * 1000n;
    state.warped = true;
    return true;
  }

  /**
   * Dates the local node's next block: one chain interval on for a
   * transaction's, and the time it is for one mined to show a wait. The node
   * would take its own clock, which runs while the script does. Returns what
   * to call once the block is there. Nothing moves before that.
   */
  async dateNextBlock(transaction: boolean): Promise<() => void> {
    const state = this.#localNow;
    if (!state) return () => {};
    const { chain, publicClient, walletClient } = this.#active;
    const { timestamp } = await publicClient.getBlock();
    let at =
      timestamp * 1000n +
      state.ahead +
      (transaction ? intervalOf(chain.blockTime) : 0n);
    const date = () =>
      walletClient!.request({
        method: "evm_setNextBlockTimestamp" as any,
        params: [numberToHex(at / 1000n)] as any,
      });
    try {
      await date();
    } catch (error) {
      // Not every node takes two blocks of the same time.
      if (at / 1000n > timestamp) throw error;
      at = (timestamp + 1n) * 1000n;
      await date();
    }
    return () => {
      state.ahead = at % 1000n;
    };
  }

  /** What runs calls one by one on the active fork's state. A node runs
   *  whole transactions only, so it is one of its own, of the node. */
  async inProcess(): Promise<SimBackend> {
    const { backend, chain, chainId, publicClient, walletClient } =
      this.#active;
    if (backend) return backend;
    const { createRevmBackend } = await import("./revm-backend");
    return createRevmBackend({
      upstreamRpcUrl: (walletClient!.transport as unknown as { url: string })
        .url,
      blockNumber: Number(await publicClient.getBlockNumber({ cacheTime: 0 })),
      chainId,
      blockTime: chain.blockTime,
      signal: this.#module.context.signal,
    });
  }

  #upstreamRpcUrl(chainId: number, chain: Chain): string | undefined {
    const transport = this.#module.getTransport(chainId);
    return (transport({ chain }) as any).value?.url as string | undefined;
  }

  #requireAuth(): TenderlyAuth {
    if (!this.#opts.auth) {
      throw new ErrorException(
        `--using ${this.mode} requires --auth-token user/project/accessKey`,
      );
    }
    return this.#opts.auth;
  }

  // ── in-process backends (ethereumjs, revm), and rpc, which drives the
  //    chain's own node through eth_simulateV1 behind the same interface ──

  async #createInProcess(
    chainId: number,
    blockNumber?: number,
  ): Promise<ForkHandle> {
    const chain = chainForId(chainId);
    const upstreamRpcUrl = this.#upstreamRpcUrl(chainId, chain);
    if (!upstreamRpcUrl) {
      const message =
        `The ${this.mode} backend requires an upstream RPC URL. Make sure a ` +
        `transport is configured for ${chainLabel(chainId)}.`;
      // For what a script prepared, it is no failure of its transactions.
      throw this.#opts.base
        ? new ProjectionError(message, {
            reason: "missing-backend",
            backend: this.mode,
            chainId,
          })
        : new ErrorException(message);
    }
    // Dynamic imports keep each backend (and the revm wasm asset) in its own
    // lazy chunk — users who never fork download neither.
    const createBackend =
      this.mode === "revm"
        ? (await import("./revm-backend")).createRevmBackend
        : this.mode === "rpc"
          ? (await import("./rpc-backend")).createRpcBackend
          : (await import("./ethereumjs-backend")).createEthereumJSBackend;
    const backend = await createBackend({
      upstreamRpcUrl,
      blockNumber: blockNumber ?? (await this.#opts.base?.(chainId)),
      chainId,
      blockTime: chain.blockTime,
      signal: this.#module.context.signal,
    });
    const publicClient = this.#reader({
      chain,
      transport: backend.transport,
    });
    return { chainId, chain, publicClient, backend };
  }

  // ── tenderly (one Virtual Environment per chain) ───────────────────────

  async #tenderlyPost(url: string, body: unknown): Promise<any> {
    const { accessKey } = this.#requireAuth();
    const response = await fetch(url, {
      method: "POST",
      signal: this.#module.context.signal,
      headers: {
        "X-Access-Key": accessKey,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new ErrorException(
        `Tenderly could not create the fork (HTTP ${response.status})`,
      );
    return response.json();
  }

  async #createTenderlyVnet(
    chainId: number,
    blockNumber?: number,
  ): Promise<ForkHandle> {
    const { user, project } = this.#requireAuth();
    const api = `https://api.tenderly.co/api/v1/account/${user}/project/${project}/vnets`;

    const vnetResponse = await this.#tenderlyPost(api, {
      slug: `evmcrispr-${Date.now()}`,
      display_name: `EVMcrispr Virtual TestNet`,
      fork_config: {
        network_id: chainId,
        block_number: blockNumber ?? "latest",
      },
      virtual_network_config: {
        chain_config: {
          chain_id: chainId,
        },
      },
      rpc_config: {
        rpc_name: "evmcrispr-fork",
        persistence_config: {
          methods: [{ method: "tenderly_simulateTransaction" }],
        },
      },
      sync_state_config: { enabled: false },
      explorer_page_config: {
        enabled: false,
        verification_visibility: "bytecode",
      },
    });

    if (!vnetResponse?.id)
      throw new ErrorException("Tenderly returned no Virtual TestNet ID");
    const rpcUrl = tenderlyRpc(vnetResponse, chainId);
    const chain = chainForId(chainId);
    this.#tenderlyLinks.push(
      `https://dashboard.tenderly.co/${user}/${project}/testnet/${vnetResponse.id}`,
    );

    return {
      chainId,
      chain,
      publicClient: this.#reader({
        chain,
        transport: forkTransport(rpcUrl),
      }),
      walletClient: createWalletClient({
        chain,
        transport: forkTransport(rpcUrl),
      }),
    };
  }

  // ── tenderly-multichain (one unified environment, N networks) ──────────

  async #createTenderlyEnvironment(
    initialChainId: number,
  ): Promise<ForkHandle> {
    const { user, project } = this.#requireAuth();
    const chainIds = [
      initialChainId,
      ...(this.#opts.multichainTargets ?? []).filter(
        (id) => id !== initialChainId,
      ),
    ];

    const api = `https://api.tenderly.co/api/public/v1/account/${user}/project/${project}/environments`;
    const response = await this.#tenderlyPost(api, {
      slug: `evmcrispr-${Date.now()}`,
      display_name: "EVMcrispr Multichain Environment",
      network_configs: chainIds.map((id) => ({
        network_id: String(id),
        block_number:
          id === initialChainId && this.#opts.blockNumber !== undefined
            ? String(this.#opts.blockNumber)
            : "latest",
        chain_config_overrides: { chain_id: String(id) },
      })),
    });

    const vnets: VirtualNetwork[] = response?.active_instance?.vnets;
    if (!response?.id || !Array.isArray(vnets))
      throw new ErrorException(
        "Tenderly returned no multichain Virtual Environment",
      );

    // A provider that names the networks can return them in any order.
    // Only use positions when no network has an ID and all are present.
    const positional =
      vnets.length === chainIds.length &&
      vnets.every((v) => networkId(v) === undefined);
    for (const [i, chainId] of chainIds.entries()) {
      const vnet = positional
        ? vnets[i]
        : vnets.find((v) => Number(networkId(v)) === chainId);
      const rpcUrl = tenderlyRpc(vnet, chainId);
      const chain = chainForId(chainId);
      this.#handles.set(chainId, {
        chainId,
        chain,
        publicClient: this.#reader({
          chain,
          transport: forkTransport(rpcUrl),
        }),
        walletClient: createWalletClient({
          chain,
          transport: forkTransport(rpcUrl),
        }),
      });
    }

    this.#tenderlyLinks.push(
      `https://dashboard.tenderly.co/${user}/${project}/environments/${response.id}`,
    );

    return this.#handles.get(initialChainId)!;
  }

  // ── anvil / hardhat (single node, dumpState/reset/loadState swap) ──────

  async #localNodeActivate(
    chainId: number,
    pinBlockNumber?: number,
  ): Promise<ForkHandle> {
    const prefix = rpcPrefix(this.mode) as "anvil" | "hardhat";
    const backendName = prefix === "anvil" ? "Anvil" : "Hardhat";
    const chain = chainForId(chainId);
    this.#node ??=
      prefix === "anvil"
        ? await localNodeUrl(
            this.#upstreamRpcUrl(chainId, chain),
            answersAsAnvil,
          )
        : LOCAL_RPC;
    const node = this.#node;

    let handle = this.#handles.get(chainId);
    if (!handle) {
      handle = {
        chainId,
        chain,
        publicClient: this.#reader({
          chain,
          transport: ownHistory(forkTransport(node)),
          pollingInterval: LOCAL_POLLING_MS,
        }),
        walletClient: createWalletClient({
          chain,
          transport: forkTransport(node),
          pollingInterval: LOCAL_POLLING_MS,
        }),
      };
      this.#handles.set(chainId, handle);
    }

    let state = this.#local.get(chainId);
    if (!state) {
      // First visit: resolve the fork source for this chain. If the
      // configured upstream points at the node we're about to reset,
      // forking from itself deadlocks — ask the node for its real
      // upstream instead.
      let upstreamRpcUrl = this.#upstreamRpcUrl(chainId, chain);
      const ownFork =
        prefix === "anvil" &&
        !!upstreamRpcUrl &&
        isSameLocalRpc(upstreamRpcUrl, node);
      if (ownFork) {
        // Only needed to come back to this chain after re-forking the node
        // onto another one: the URL whoever started the node declared, or
        // the one anvil reports (before 1.9; later ones redact it to its
        // origin).
        upstreamRpcUrl = declaredForkUrl(chainId);
        if (!upstreamRpcUrl) {
          try {
            const nodeInfo = (await handle.walletClient!.request({
              method: "anvil_nodeInfo" as any,
              params: [] as any,
            })) as { forkConfig?: { forkUrl?: string } } | undefined;
            upstreamRpcUrl = completeUrl(nodeInfo?.forkConfig?.forkUrl);
          } catch {
            upstreamRpcUrl = undefined;
          }
        }
      }
      state = {
        upstreamRpcUrl,
        ownFork,
        forkBlockNumber:
          pinBlockNumber !== undefined ? BigInt(pinBlockNumber) : undefined,
        started:
          ownFork && this.#nodeOnOwnFork
            ? await startedWith(handle.publicClient, chainId)
            : undefined,
        warped: false,
        ahead: 0n,
        baseFee: 0n,
      };
      this.#local.set(chainId, state);
    }

    const resetParams: any[] = [];
    if (state.ownFork && this.#nodeOnOwnFork) {
      // A reset that names no URL keeps the node's own: nothing to know.
      const forking: any = {};
      if (state.forkBlockNumber !== undefined) {
        forking.blockNumber = Number(state.forkBlockNumber);
      }
      resetParams.push({ forking });
    } else if (state.upstreamRpcUrl) {
      const forking: any = { jsonRpcUrl: state.upstreamRpcUrl };
      if (state.forkBlockNumber !== undefined) {
        forking.blockNumber = Number(state.forkBlockNumber);
      }
      resetParams.push({ forking });
    } else if (state.ownFork) {
      // A bare reset would leave fork mode: an empty chain, not this one.
      throw new ErrorException(
        `cannot switch back to ${chainLabel(chainId)} in this fork: its RPC is the ${backendName} node itself, which does not report the URL it forks. Point ${chainLabel(chainId)}'s RPC at that upstream, or set EVMCRISPR_FORK_URL_${chainId} to it where the node was started, to switch chains in and out of it.`,
      );
    }

    this.#resets++;
    // Re-forking pulls fresh state from the upstream RPC; at `latest` on a
    // loaded machine the first attempt can outlive the transport timeout
    // while the node is still fetching. The reset is idempotent — retry
    // before declaring the backend dead.
    let resetError: Error | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await handle.walletClient!.request({
          method: `${prefix}_reset` as any,
          params: resetParams as any,
        });
        resetError = undefined;
        break;
      } catch (e) {
        resetError = e as Error;
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
    if (resetError) {
      throw new ErrorException(
        `Failed to reset ${backendName} at ${node}. Make sure ${backendName} is running: ${resetError.message}`,
      );
    }
    if (!state.ownFork && state.upstreamRpcUrl) this.#nodeOnOwnFork = false;

    if (prefix === "anvil") await followChain(handle, state.started);
    state.baseFee = (await handle.publicClient.getBlock()).baseFeePerGas ?? 0n;

    // Pin the fork base on first visit so revisits re-fork the same block.
    if (state.forkBlockNumber === undefined) {
      const blockNumberHex = (await handle.publicClient.request({
        method: "eth_blockNumber",
      })) as `0x${string}`;
      state.forkBlockNumber = BigInt(blockNumberHex);
    }

    if (state.replay) return state.replay;
    if (
      prefix === "anvil" &&
      needsArbSys(chainId, this.mode) &&
      (await hasPartialArbSys(handle.publicClient))
    ) {
      // anvil_setCode cannot replace this precompile in mined transactions.
      // Replay on the same local fork, where a per-block override can.
      const { createRpcBackend } = await import("./rpc-backend");
      const backend = await createRpcBackend({
        upstreamRpcUrl: node,
        blockNumber: Number(state.forkBlockNumber),
        chainId,
        signal: this.#module.context.signal,
        repeatCodeAt: ARB_SYS,
      });
      state.replay = {
        chainId,
        chain,
        backend,
        publicClient: this.#reader({
          chain,
          transport: backend.transport,
        }),
      };
      return state.replay;
    }

    if (state.stateBlob) {
      await handle.walletClient!.request({
        method: `${prefix}_loadState` as any,
        params: [state.stateBlob] as any,
      });
      if (state.warped) {
        // The loaded blocks are dated as they were, but whether the clock
        // goes on from them depends on the Anvil: some go back to the
        // fork's time. A block dated after the last one settles it.
        const { timestamp } = await handle.publicClient.getBlock();
        await handle.walletClient!.request({
          method: "evm_setNextBlockTimestamp" as any,
          params: [numberToHex(timestamp + 1n)] as any,
        });
        await handle.walletClient!.request({
          method: `${prefix}_mine` as any,
          params: [numberToHex(1n)] as any,
        });
      }
    }

    return handle;
  }

  async #localNodeSaveActive(): Promise<void> {
    const prefix = rpcPrefix(this.mode);
    const current = this.#active;
    const state = this.#local.get(current.chainId);
    if (!state || state.replay) return;
    try {
      state.stateBlob = (await current.walletClient!.request({
        method: `${prefix}_dumpState` as any,
        params: [] as any,
      })) as `0x${string}`;
    } catch (e) {
      throw new ErrorException(
        `cross-chain simulation with --using ${this.mode} needs ` +
          `${prefix}_dumpState/${prefix}_loadState support on the node ` +
          `(Anvil supports both; plain Hardhat does not): ${(e as Error).message}`,
      );
    }
  }
}

/** Some Anvil builds implement only arbBlockNumber at the native address.
 *  Older nodes can return empty data or revert on Arbitrum's stub code. */
async function hasPartialArbSys(client: PublicClient): Promise<boolean> {
  try {
    await client.request({
      method: "eth_call",
      params: [
        { to: ARB_SYS, data: toFunctionSelector("arbChainID()") },
        "latest",
      ],
    });
    return false;
  } catch (error) {
    return error instanceof Error && /\bPrecompileError\b/.test(error.message);
  }
}
