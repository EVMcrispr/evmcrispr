import { Database } from "bun:sqlite";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const CHAIN_ID = 100;

/**
 * The anvil this process talks to.
 *
 * A port rather than a constant, because more than one test runner can be
 * working in the same checkout at once — a second runner sharing an anvil
 * resets the fork, mines and mutates state under the first, which surfaces as
 * failures that reproduce nowhere and look like flakiness in whatever suite
 * happened to be reading at the time.
 *
 * `run-integration-tests.ts` acquires a port and exports it, so its child test
 * processes inherit it. A bare `bun test` with nothing set falls back to the
 * default only outside any test process: the test preload claims a port of
 * its own for a `bun test` that inherited none (`claimAnvilPort`), so test
 * processes of parallel sessions never share an anvil.
 *
 * Read through the functions, never cached at module load: the runner sets the
 * variable after this module is imported.
 */
export const DEFAULT_ANVIL_PORT = 8545;
export const ANVIL_PORT_ENV = "EVMCRISPR_ANVIL_PORT";

export function anvilPort(): number {
  const raw = process.env[ANVIL_PORT_ENV];
  const port = raw === undefined ? DEFAULT_ANVIL_PORT : Number(raw);
  return Number.isInteger(port) && port > 0 ? port : DEFAULT_ANVIL_PORT;
}

export function anvilUrl(): string {
  return `http://127.0.0.1:${anvilPort()}`;
}

/**
 * Fallback gnosis fork block for when the upstream RPC can't be asked for
 * a fresh one. Only used offline — a stale pin makes DRPC walk the
 * archive for every state read, which backs up anvil 1.5.x's upstream
 * request queue and deadlocks it, so the real block is resolved
 * dynamically by `getForkBlockNumber`.
 */
const FALLBACK_FORK_BLOCK = 47440000;

/** Stay clear of reorgs; gnosis finalizes well within this. */
const REORG_MARGIN_BLOCKS = 100;
/** Round the fork block down to this bucket (~85 min of gnosis blocks) so
 *  every test process in a session — and CI runs close in time — pick the
 *  SAME block: foundry's disk RPC cache and DRPC's cache are both keyed by
 *  (chain, block). Gnosis only: on mainnet the same bucket is ~3.3 h of
 *  blocks, which pushes DRPC onto its archive path for every state read
 *  (first reads went from ~1 s to >30 s in CI), so other chains fork at
 *  latest instead. */
const BLOCK_BUCKET = 1000;

/** DRPC network slugs for the chains the tests fork. */
export const DRPC_NETWORKS: Record<number, string> = {
  1: "ethereum",
  10: "optimism",
  100: "gnosis",
  137: "polygon",
  8453: "base",
  42161: "arbitrum",
};

let forkBlock: Promise<number> | undefined;

/**
 * Fork block for a chain. Gnosis (the shared anvil's chain) resolves once
 * per process to latest minus a reorg margin, rounded down to the shared
 * bucket — never stale, on state DRPC serves cheaply — with a pinned
 * fallback offline. Every other chain resolves to undefined: fork at
 * latest (see BLOCK_BUCKET for why pinning them back is a net loss).
 */
export function getForkBlockNumber(): Promise<number>;
export function getForkBlockNumber(
  chainId: number,
): Promise<number | undefined>;
export function getForkBlockNumber(
  chainId: number = CHAIN_ID,
): Promise<number | undefined> {
  if (chainId !== CHAIN_ID) return Promise.resolve(undefined);
  forkBlock ??= (async () => {
    const endpoint = getEndpoint();
    if (!endpoint) return FALLBACK_FORK_BLOCK;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "eth_blockNumber",
          params: [],
          id: 1,
        }),
        signal: AbortSignal.timeout(5000),
      });
      const { result } = (await res.json()) as { result?: string };
      if (!result) return FALLBACK_FORK_BLOCK;
      const latest = Number(BigInt(result));
      return (
        Math.floor((latest - REORG_MARGIN_BLOCKS) / BLOCK_BUCKET) * BLOCK_BUCKET
      );
    } catch {
      return FALLBACK_FORK_BLOCK;
    }
  })();
  return forkBlock;
}

export function getEndpoint(chainId: number = CHAIN_ID): string | undefined {
  const override = process.env[`EVMCRISPR_RPC_URL_${chainId}`];
  if (override) return override;
  const apiKey = process.env.VITE_DRPC_API_KEY;
  const network = DRPC_NETWORKS[chainId];
  return apiKey && network
    ? `https://lb.drpc.live/${network}/${apiKey}`
    : undefined;
}

/**
 * The repo's `.env`: the checkout's own, or, in a git worktree that has none
 * (it is untracked, so a new worktree never does), the main checkout's.
 */
export function envFilePath(
  root: string = resolve(import.meta.dir, ".."),
): string | undefined {
  const own = join(root, ".env");
  if (existsSync(own)) return own;
  try {
    // A worktree's `.git` is a file naming its git dir, whose `commondir`
    // leads to the main checkout's `.git`.
    const gitFile = readFileSync(join(root, ".git"), "utf8");
    const gitDir = /^gitdir:\s*(.+)$/m.exec(gitFile)?.[1]?.trim();
    if (!gitDir) return undefined;
    const absGitDir = resolve(root, gitDir);
    const commonDir = resolve(
      absGitDir,
      readFileSync(join(absGitDir, "commondir"), "utf8").trim(),
    );
    const shared = join(dirname(commonDir), ".env");
    return existsSync(shared) ? shared : undefined;
  } catch {
    // `.git` is a directory (the main checkout) or unreadable.
    return undefined;
  }
}

export async function loadEnv(): Promise<void> {
  const path = envFilePath();
  if (path) {
    const text = await Bun.file(path).text();
    for (const line of text.split("\n")) {
      const [key, ...rest] = line.split("=");
      if (key && !key.startsWith("#")) {
        process.env[key.trim()] = rest.join("=").trim();
      }
    }
  }
}

export async function isAnvilRunning(): Promise<boolean> {
  try {
    const res = await fetch(anvilUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "net_version", id: 1 }),
      // A busy anvil that answers slowly is still running; a hung probe
      // must not stall the preload (or spawn a doomed second instance).
      signal: AbortSignal.timeout(2000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Whether anvil serves fork state, not just RPC: a node mid-reset (or one
 * whose upstream stopped answering) reports a block number but returns
 * null for the block itself, which forks built on top of it then trip
 * over as "block not found on upstream".
 */
export async function isAnvilHealthy(): Promise<boolean> {
  try {
    const res = await fetch(anvilUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "eth_getBlockByNumber",
        params: ["latest", false],
        id: 1,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { result?: unknown };
    return body.result != null;
  } catch {
    return false;
  }
}

/**
 * Make anvil mine as the block it forked says. A reset moves the fork, and
 * the latest block then shows the fork's base fee and gas limit, but the node
 * goes on asking for the ones it had: a transaction priced from the latest
 * block is refused ("max fee per gas less than block base fee") whenever an
 * earlier test left the fee high. The chain id is kept the same way.
 */
export async function followForkedBlock(chainId = 100): Promise<void> {
  const rpc = async (method: string, params: unknown[]): Promise<any> => {
    const res = await fetch(anvilUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(5000),
    });
    const { result, error } = (await res.json()) as {
      result?: unknown;
      error?: { message: string };
    };
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  };
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  await rpc("anvil_setChainId", [chainId]);
  if (block.baseFeePerGas)
    await rpc("anvil_setNextBlockBaseFeePerGas", [block.baseFeePerGas]);
  await rpc("evm_setBlockGasLimit", [block.gasLimit]);
}

/** What to do when a `bun test` process is done, after every file: the test
 *  preload runs them. An `afterAll` in a module that test files share runs
 *  after the first file that loads it instead. */
export const atTestRunEnd: (() => void)[] = [];

/**
 * Reset a running anvil back to a pristine fork: discards every mutation
 * (mints, balances, sim:fork's reset-to-latest) so each caller starts
 * from identical state. Cheap because foundry's disk RPC cache is keyed
 * by (chain, block) and processes share the bucketed block. Returns false
 * when the node didn't answer (wedged or down).
 */
export async function resetAnvil(endpoint: string): Promise<boolean> {
  try {
    const res = await fetch(anvilUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "anvil_reset",
        params: [
          {
            forking: {
              jsonRpcUrl: endpoint,
              blockNumber: await getForkBlockNumber(),
            },
          },
        ],
        id: 1,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { error?: unknown };
    if (body.error !== undefined) return false;
    await followForkedBlock();
    return true;
  } catch {
    return false;
  }
}

/**
 * Kill a wedged anvil squatting on the port: anvil 1.5.x can deadlock (see
 * FALLBACK_FORK_BLOCK note) leaving a process that holds the port but answers
 * nothing — every later test run then fails with a confusing startup
 * timeout. Returns true if a listener was killed.
 */
export function killStaleAnvil(): boolean {
  const port = String(anvilPort());
  const lsof = Bun.spawnSync(["lsof", "-t", `-i:${port}`, "-sTCP:LISTEN"]);
  const pids = lsof.stdout.toString().trim().split("\n").filter(Boolean);
  let killed = false;
  for (const pid of pids) {
    const comm = Bun.spawnSync(["ps", "-o", "comm=", "-p", pid])
      .stdout.toString()
      .trim();
    if (comm === "anvil") {
      process.kill(Number(pid), "SIGKILL");
      killed = true;
    }
  }
  return killed;
}

export async function spawnAnvil(
  endpoint: string,
): Promise<ReturnType<typeof Bun.spawn>> {
  return Bun.spawn(
    [
      "anvil",
      "--fork-url",
      endpoint,
      "--fork-block-number",
      String(await getForkBlockNumber()),
      "--chain-id",
      String(CHAIN_ID),
      "--port",
      String(anvilPort()),
      "--silent",
    ],
    // Quiet the expected "Address already in use" of a lost startup race;
    // real failures surface through the readiness timeout.
    { stderr: "ignore" },
  );
}

export async function waitForAnvil(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isAnvilRunning()) return true;
    await Bun.sleep(500);
  }
  return false;
}

/**
 * Make sure a responsive anvil is serving this process's anvil URL: reuse a live one,
 * replace a wedged one, or start a fresh one. Returns the spawned process
 * when this call started it (the caller owns shutdown), undefined when an
 * existing instance was reused or no endpoint is configured.
 */
export async function ensureAnvil(): Promise<
  ReturnType<typeof Bun.spawn> | undefined
> {
  if (await isAnvilRunning()) return undefined;

  const endpoint = getEndpoint();
  if (!endpoint) return undefined;

  if (killStaleAnvil()) {
    console.warn("anvil: killed a stale instance squatting on the port");
    await Bun.sleep(300);
  }

  // Parallel test processes race to start the shared anvil. A small jitter
  // plus a re-check lets most losers see the winner instead of colliding on
  // the port; a collision is still harmless (the loser exits silently and
  // the readiness wait below finds the winner).
  await Bun.sleep(Math.random() * 300);
  let anvil: ReturnType<typeof Bun.spawn> | undefined;
  if (!(await isAnvilRunning())) {
    anvil = await spawnAnvil(endpoint);
  }

  if (!(await waitForAnvil(30_000))) {
    throw new Error(
      "Anvil failed to start within 30s (check VITE_DRPC_API_KEY and whether the port is blocked)",
    );
  }

  // If we spawned a process that lost the port race, it has already
  // exited — nothing for the caller to kill later.
  if (anvil && anvil.exitCode !== null) return undefined;
  return anvil;
}

/**
 * Claim a port for this runner, so two runners in the same checkout never
 * share an anvil.
 *
 * Lowest free port wins, which means a single runner reuses the same one run
 * after run and keeps its anvil warm — the reason the fork block is bucketed
 * in the first place. A lock file holds the owning pid; a lock whose process
 * is gone is reclaimed, so a killed runner does not strand a port.
 *
 * Creation is exclusive (`wx`), so two runners racing for the same port cannot
 * both win it.
 */
const PORT_RANGE = 32;

/** Refuse a lock directory another user could plant files or links in. */
export function checkLockDir(dir: string): void {
  const st = lstatSync(dir);
  const uid = process.getuid?.();
  if (
    !st.isDirectory() ||
    (uid !== undefined && st.uid !== uid) ||
    (st.mode & 0o077) !== 0
  )
    throw new Error(
      `anvil lock directory ${dir} is not private: it must be a directory of yours, mode 0700`,
    );
}

let lockDir: string | undefined;

/** Where the port locks live: per user (every checkout and worktree of
 *  theirs sees the same claims), private to them. */
export function anvilLockDir(): string {
  if (lockDir) return lockDir;
  const runtime = process.env.XDG_RUNTIME_DIR;
  const dir = runtime
    ? join(runtime, "evmcrispr-anvil-ports")
    : join(tmpdir(), `evmcrispr-anvil-ports-${process.getuid?.() ?? "user"}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkLockDir(dir);
  lockDir = dir;
  return dir;
}

/** The lock file of `port`, holding the pid of the runner that claimed it. */
export function anvilPortLock(port: number): string {
  return join(anvilLockDir(), `${port}.lock`);
}

/** Run `claim` while no other process runs one. The lock is the system's on
 *  an open file, so it ends with the process that holds it. */
function oneAtATime<T>(claim: () => T): T {
  const db = new Database(join(anvilLockDir(), "claims.sqlite"));
  try {
    db.run("PRAGMA busy_timeout = 10000");
    db.run("BEGIN IMMEDIATE");
    return claim();
  } finally {
    db.close();
  }
}

/** Claim `port` for this process: a free port, or one whose claimer is
 *  gone. A stale lock is replaced (removed, then created exclusively),
 *  never written through. */
export function claimLock(port: number): boolean {
  return oneAtATime(() => {
    const lock = anvilPortLock(port);
    const create = () => {
      // Never there without its pid, which reads as stale.
      const written = `${lock}.${process.pid}`;
      writeFileSync(written, String(process.pid));
      try {
        linkSync(written, lock);
        return true;
      } catch {
        return false;
      } finally {
        rmSync(written, { force: true });
      }
    };
    if (create()) return true;
    let owner = 0;
    try {
      if (!lstatSync(lock).isSymbolicLink())
        owner = Number(readFileSync(lock, "utf8"));
    } catch {
      // Gone meanwhile, or unreadable: treat as stale.
    }
    if (owner === process.pid) return true;
    if (Number.isInteger(owner) && owner > 0 && pidAlive(owner)) return false;
    rmSync(lock, { force: true });
    return create();
  });
}

/** Whether a live runner other than this process claimed `port`. */
export function claimedByAnotherRunner(port: number): boolean {
  let owner: number;
  try {
    const lock = anvilPortLock(port);
    if (lstatSync(lock).isSymbolicLink()) return false;
    owner = Number(readFileSync(lock, "utf8"));
  } catch {
    return false;
  }
  return Number.isInteger(owner) && owner !== process.pid && pidAlive(owner);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Claim a port for this process and export it, unless it inherited one (a
 * runner's, or `with-anvil`'s). Returns the release, or undefined when there
 * was nothing to claim.
 */
export function claimAnvilPort(): (() => void) | undefined {
  if (process.env[ANVIL_PORT_ENV] !== undefined) return undefined;
  const { port, release } = acquireAnvilPort();
  process.env[ANVIL_PORT_ENV] = String(port);
  return () => {
    release();
    if (process.env[ANVIL_PORT_ENV] === String(port))
      delete process.env[ANVIL_PORT_ENV];
  };
}

export function acquireAnvilPort(): { port: number; release: () => void } {
  for (let i = 0; i < PORT_RANGE; i++) {
    const port = DEFAULT_ANVIL_PORT + i;
    if (!claimLock(port)) continue;
    const lock = anvilPortLock(port);
    return {
      port,
      release: () => {
        try {
          if (
            !lstatSync(lock).isSymbolicLink() &&
            Number(readFileSync(lock, "utf8")) === process.pid
          )
            rmSync(lock);
        } catch {
          // Already gone; nothing to release.
        }
      },
    };
  }
  throw new Error(
    `no free anvil port in ${DEFAULT_ANVIL_PORT}..${DEFAULT_ANVIL_PORT + PORT_RANGE - 1}`,
  );
}
