/**
 * A local RPC server between the tests' forks and a chain's RPC, which keeps
 * what cannot change: a read that names its block. Every suite forks the
 * same block, each on an anvil of its own that starts again at every reset,
 * so the same accounts and slots are asked for over and over.
 *
 * What it keeps is shared by every run on the machine, for a day, in the
 * user's cache directory. Anything else goes to the chain's RPC each time.
 *
 * The chain ends at one block: a fork at the latest one, which a `sim:fork`
 * makes, is then the same fork in every test.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DRPC_NETWORKS, getEndpoint, getForkBlockNumber } from "./anvil-config";

/** The one before a test's mock server takes its place. */
const realFetch = globalThis.fetch;

interface Call {
  id?: unknown;
  method: string;
  params?: unknown[];
}
interface Reply {
  result?: unknown;
  error?: unknown;
}

export interface RpcCache {
  url: string;
  /** Requests answered from what was kept, and those that were not. */
  stats: { kept: number; asked: number; passed: number };
  stop(): void;
}

/** Where each method that reads at a block takes it. */
const BLOCK_PARAM: Record<string, number> = {
  eth_getBalance: 1,
  eth_getTransactionCount: 1,
  eth_getCode: 1,
  eth_getAccount: 1,
  eth_getAccountInfo: 1,
  eth_getStorageAt: 2,
  eth_getProof: 2,
  eth_call: 1,
  eth_feeHistory: 1,
  eth_getBlockByNumber: 0,
  eth_getBlockReceipts: 0,
  eth_getTransactionByBlockNumberAndIndex: 0,
};
/** A transaction the chain does not have stays so: the tests send theirs to
 *  forks, whose nodes ask the chain for what they have not mined yet. */
const OF_A_FORK = new Set([
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
]);
const DAY = 86_400_000;
/** An RPC keeps the state of its last blocks at hand (128 in most nodes);
 *  further back it goes to its archive, slow on these chains. */
const HEAD_AGE = 5 * 60_000;

const isNumber = (at: unknown) =>
  typeof at === "string" && /^0x[0-9a-f]+$/i.test(at);

/** `call`, with the chain ending at block `head`. */
export function atHead(call: Call, head: string): Call {
  const params = [...(call.params ?? [])];
  const ended = (at: unknown) =>
    ["latest", "pending", "safe", "finalized"].includes(at as string)
      ? head
      : at;
  if (call.method === "eth_getLogs") {
    const filter = { ...(params[0] as Record<string, unknown>) };
    if (!filter.blockHash) {
      filter.fromBlock = ended(filter.fromBlock ?? "latest");
      filter.toBlock = ended(filter.toBlock ?? "latest");
    }
    params[0] = filter;
  } else if (call.method in BLOCK_PARAM) {
    const at = BLOCK_PARAM[call.method];
    params[at] = ended(params[at] ?? "latest");
  }
  return { ...call, params };
}

/** The key a call is kept under, if its answer cannot change. */
export function keyOf({ method, params = [] }: Call): string | undefined {
  if (method === "eth_chainId" || method === "net_version") return method;
  if (method === "eth_getLogs") {
    const { fromBlock, toBlock, blockHash } = (params[0] ?? {}) as Record<
      string,
      unknown
    >;
    if (!blockHash && !(isNumber(fromBlock) && isNumber(toBlock)))
      return undefined;
  } else if (method !== "eth_getBlockByHash" && !OF_A_FORK.has(method)) {
    const at = BLOCK_PARAM[method];
    if (at === undefined) return undefined;
    const block = params[at];
    const named =
      isNumber(block) ||
      (typeof block === "object" && block !== null && "blockHash" in block);
    if (!named) return undefined;
  }
  return `${method} ${JSON.stringify(params).toLowerCase()}`;
}

export function rpcCacheFile(): string {
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(base, "evmcrispr-tests", "rpc.sqlite");
}

/** Serve `chainId` from `upstream`, keeping in `file` what cannot change. */
export function serveRpcCache({
  chainId,
  upstream,
  head,
  file = rpcCacheFile(),
}: {
  chainId: number;
  upstream: string;
  /** The block the chain ends at. Left out, its latest when first asked
   *  for, then that one for as long as an RPC reads it fast. */
  head?: number;
  file?: string;
}): RpcCache {
  if (file !== ":memory:")
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file, { create: true });
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");
  // A cache: losing the last writes of a crash costs a few reads.
  db.run("PRAGMA synchronous = OFF");
  db.run(
    "CREATE TABLE IF NOT EXISTS replies (key TEXT PRIMARY KEY, result TEXT, at INTEGER) WITHOUT ROWID",
  );
  db.run("DELETE FROM replies WHERE at < ?", [Date.now() - DAY]);
  const find = db.query<{ result: string }, [string]>(
    "SELECT result FROM replies WHERE key = ?",
  );
  const keep = db.query("INSERT OR REPLACE INTO replies VALUES (?, ?, ?)");
  const stats = { kept: 0, asked: 0, passed: 0 };

  const ask = async (body: unknown): Promise<any> => {
    const res = await realFetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    return res.json();
  };
  // One read of each thing, however many ask for it at once.
  const reading = new Map<string, Promise<Reply>>();
  let last: string | Promise<string> | undefined =
    head === undefined ? undefined : `0x${head.toString(16)}`;
  const findHead = db.query<{ result: string }, [string, number]>(
    "SELECT result FROM replies WHERE key = ? AND at > ?",
  );
  /** The block a chain with no given head ends at: the one another run has
   *  settled on lately, or its latest. */
  const settle = async (): Promise<string> => {
    const key = `${chainId} head`;
    const settled = findHead.get(key, Date.now() - HEAD_AGE);
    if (settled) return settled.result;
    const { result } = await ask({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_blockNumber",
      params: [],
    });
    if (typeof result !== "string") throw new Error("no latest block");
    keep.run(key, result, Date.now());
    return result;
  };
  const answer = async (given: Call): Promise<Reply> => {
    last ??= settle().catch((err) => {
      last = undefined;
      throw err;
    });
    const end = await last;
    if (given.method === "eth_blockNumber") return { result: end };
    const call = atHead(given, end);
    const { method, params = [] } = call;
    const read = async (): Promise<Reply> => {
      const request = (method: string, params: unknown[]) =>
        ask({ jsonrpc: "2.0", id: 1, method, params });
      const { result, error } = await request(method, params);
      // Anvil can forward a fork simulation pinned by hash to a node
      // that accepts only block numbers. Bypass the cache for both
      // canonicality checks so a reorg cannot validate a stale answer.
      const hash = params[1];
      if (
        method === "eth_simulateV1" &&
        error?.code === -32602 &&
        params.length === 2 &&
        typeof hash === "string" &&
        /^0x[0-9a-f]{64}$/i.test(hash)
      ) {
        const { result: block } = await request("eth_getBlockByHash", [
          hash,
          false,
        ]);
        if (
          !isNumber(block?.number) ||
          block.hash?.toLowerCase() !== hash.toLowerCase()
        )
          return { error };
        const canonical = async () => {
          const { result } = await request("eth_getBlockByNumber", [
            block.number,
            false,
          ]);
          return result?.hash?.toLowerCase() === hash.toLowerCase();
        };
        if (await canonical()) {
          const retry = await request(method, [params[0], block.number]);
          if (retry.error) return { error: retry.error };
          if (await canonical()) return { result: retry.result };
        }
      }
      return error ? { error } : { result };
    };
    const name = keyOf(call);
    if (!name) {
      stats.passed++;
      return read();
    }
    const key = `${chainId} ${name}`;
    const found = find.get(key);
    if (found) {
      stats.kept++;
      return { result: JSON.parse(found.result) };
    }
    const running = reading.get(key);
    if (running) {
      stats.kept++;
      return running;
    }
    stats.asked++;
    const reply = read().then((got) => {
      // An error may be the RPC's, and a null a block it does not have yet.
      if (
        got.result !== undefined &&
        (got.result !== null || OF_A_FORK.has(method))
      )
        keep.run(key, JSON.stringify(got.result), Date.now());
      return got;
    });
    reading.set(key, reply);
    reply.finally(() => reading.delete(key)).catch(() => {});
    return reply;
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      const body = (await req.json()) as Call | Call[];
      const one = async (call: Call) => {
        let reply: Reply;
        try {
          reply = await answer(call);
        } catch (err) {
          reply = { error: { code: -32603, message: (err as Error).message } };
        }
        return { jsonrpc: "2.0", id: call.id ?? null, ...reply };
      };
      return Response.json(
        Array.isArray(body)
          ? await Promise.all(body.map(one))
          : await one(body),
      );
    },
  });
  return {
    // With a path: an address without one is, to `sim:fork`, what anvil
    // leaves of a URL it redacts.
    url: `http://127.0.0.1:${server.port}/${chainId}`,
    stats,
    stop() {
      void server.stop(true);
      db.close();
    },
  };
}

/**
 * Have every chain the tests read go through the cache, for this process and
 * those it starts: each chain's RPC is named in the environment, and one
 * already named there (by the user, or by the runner that started this
 * process) is left as it is. Gnosis ends at the block the tests' anvil
 * forks, the others at one the runs of a few minutes share.
 */
export async function cacheChainReads(): Promise<
  (() => void) & { stats(): string }
> {
  const served: { name: string; cache: RpcCache }[] = [];
  for (const chainId of Object.keys(DRPC_NETWORKS).map(Number)) {
    const name = `EVMCRISPR_RPC_URL_${chainId}`;
    const upstream = getEndpoint(chainId);
    if (process.env[name] || !upstream) continue;
    const head = await getForkBlockNumber(chainId);
    served.push({ name, cache: serveRpcCache({ chainId, upstream, head }) });
  }
  for (const { name, cache } of served) process.env[name] = cache.url;
  const stop = () => {
    for (const { name, cache } of served) {
      if (process.env[name] === cache.url) delete process.env[name];
      cache.stop();
    }
  };
  const sum = (stat: keyof RpcCache["stats"]) =>
    served.reduce((total, { cache }) => total + cache.stats[stat], 0);
  return Object.assign(stop, {
    stats: () =>
      `Chain reads: ${sum("kept")} from the cache, ${sum("asked") + sum("passed")} from the RPCs.`,
  });
}
