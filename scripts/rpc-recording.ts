/**
 * A local RPC server between the tests and a chain. It answers from a
 * recording committed to the repo: the chain as it was at one block, so a
 * run neither waits for the chain's RPC nor changes with the chain.
 *
 * A recording holds accounts, slots and blocks rather than requests: Anvil's
 * versions ask for the same state through different methods. What it does not
 * hold is read from the chain at the recorded block, and the run says so at
 * the end.
 *
 * Record again (at the chain's latest block) with EVMCRISPR_RPC_RECORD=1;
 * see `modules/eez/test/forks.ts`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Hex = `0x${string}`;
interface Account {
  balance: Hex;
  nonce: Hex;
  code: Hex;
}
interface Reply {
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
export interface Recording {
  /** The block the chain is read at. */
  block: Hex;
  /** Its hash, by which newer Anvils name it (EIP-1898). Recordings made
   *  before it was kept have none. */
  hash?: Hex;
  accounts: Record<string, Account>;
  /** By address, then slot. */
  storage: Record<string, Record<string, Hex>>;
  /** Any other request, by method and parameters. */
  replies: Record<string, Reply>;
}

export interface RecordedRpc {
  url: string;
  /** Requests the recording could not answer, by method and parameters. */
  missed: string[];
  /** Write the recording, when recording. */
  save(): void;
  stop(): void;
}

const word = (slot: string): Hex =>
  `0x${BigInt(slot).toString(16).padStart(64, "0")}`;

/** Where each method takes the block it reads at. */
const BLOCK_PARAM: Record<string, number> = {
  eth_getBalance: 1,
  eth_getTransactionCount: 1,
  eth_getCode: 1,
  eth_getAccountInfo: 1,
  eth_getStorageAt: 2,
  eth_call: 1,
  eth_estimateGas: 1,
  eth_getProof: 2,
  eth_feeHistory: 1,
  eth_getBlockByNumber: 0,
  eth_getBlockReceipts: 0,
};
/** The beacon roots contract (EIP-4788). Each block a fork mines writes the
 *  two slots its own timestamp picks, so which ones are read changes with the
 *  clock and no recording holds them all. */
const BEACON_ROOTS = "0x000f3df6d732807ef1319fb7b8bb8522d0beac02";
/** Asked mostly for what only exists on a fork (a transaction the test
 *  sent): the chain has none unless the recording says so. */
const OF_THE_FORK = new Set([
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
]);

/** A revert, or a method the node does not have. */
const isOfTheChain = ({ code, message }: { code: number; message: string }) =>
  code === 3 || code === -32601 || /revert/i.test(message);

export function serveRecordedRpc({
  upstream,
  file,
  record = process.env.EVMCRISPR_RPC_RECORD === "1",
}: {
  upstream: string;
  file: string;
  record?: boolean;
}): RecordedRpc {
  if (!record && !existsSync(file))
    throw new Error(`no recording at ${file}: run with EVMCRISPR_RPC_RECORD=1`);
  const missed: string[] = [];

  const ask = async (method: string, params: unknown[]): Promise<Reply> => {
    const res = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    const { result, error } = (await res.json()) as Reply;
    return error ? { error } : { result };
  };
  const value = async (method: string, params: unknown[]): Promise<Hex> => {
    const { result, error } = await ask(method, params);
    if (error) throw new Error(`${method}: ${error.message}`);
    return result as Hex;
  };

  const recording: Promise<Recording> = record
    ? ask("eth_getBlockByNumber", ["latest", false]).then(
        ({ result, error }) => {
          if (error) throw new Error(`eth_getBlockByNumber: ${error.message}`);
          const { number, hash } = result as { number: Hex; hash: Hex };
          return {
            block: number,
            hash,
            accounts: {},
            storage: {},
            replies: {},
          };
        },
      )
    : Promise.resolve(
        JSON.parse(
          new TextDecoder().decode(Bun.gunzipSync(readFileSync(file))),
        ),
      );
  let recorded: Recording | undefined;

  // One read of each thing, however many ask for it at once.
  const reading = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    let running = reading.get(key) as Promise<T> | undefined;
    if (!running) {
      if (!record) missed.push(key);
      running = read();
      reading.set(key, running);
      running.catch(() => reading.delete(key));
    }
    return running;
  };

  const account = async (address: string): Promise<Account> => {
    const { accounts, block } = await recording;
    const key = address.toLowerCase();
    accounts[key] ??= await once(`account ${key}`, async () => {
      const [balance, nonce, code] = await Promise.all([
        value("eth_getBalance", [key, block]),
        value("eth_getTransactionCount", [key, block]),
        value("eth_getCode", [key, block]),
      ]);
      return { balance, nonce, code };
    });
    return accounts[key];
  };
  const slot = async (address: string, at: string): Promise<Hex> => {
    const { storage, block } = await recording;
    const key = address.toLowerCase();
    if (key === BEACON_ROOTS) return word("0x0");
    storage[key] ??= {};
    storage[key][word(at)] ??= await once(`slot ${key} ${word(at)}`, () =>
      value("eth_getStorageAt", [key, word(at), block]),
    );
    return storage[key][word(at)];
  };

  const answer = async (method: string, given: unknown[]): Promise<Reply> => {
    recorded ??= await recording;
    const { block, hash, replies } = recorded;
    if (method === "eth_blockNumber") return { result: block };
    // A hint of what a transaction reads, asked with what each run makes up
    // (a random secret): no recording holds them all, and a fork reads the
    // same without it.
    if (method === "eth_createAccessList")
      return { error: { code: -32601, message: "method not found" } };
    const params = [...given];
    const at = BLOCK_PARAM[method];
    if (at !== undefined) {
      const tag = params[at] ?? "latest";
      const { blockHash, blockNumber } = tag as {
        blockHash?: string;
        blockNumber?: string;
      };
      if (
        ["latest", "pending", "safe", "finalized"].includes(tag as string) ||
        (blockHash && blockHash.toLowerCase() === hash) ||
        blockNumber === block
      )
        params[at] = block;
      // The chain ends at the recorded block.
      else if (
        method === "eth_getBlockByNumber" &&
        typeof tag === "string" &&
        tag.startsWith("0x") &&
        BigInt(tag) > BigInt(block)
      )
        return { result: null };
    }
    if (at !== undefined && params[at] === block) {
      const address = params[0] as string;
      switch (method) {
        case "eth_getBalance":
          return { result: (await account(address)).balance };
        case "eth_getTransactionCount":
          return { result: (await account(address)).nonce };
        case "eth_getCode":
          return { result: (await account(address)).code };
        case "eth_getAccountInfo":
          return { result: await account(address) };
        case "eth_getStorageAt":
          return { result: await slot(address, params[1] as string) };
      }
    }
    const key = `${method} ${JSON.stringify(params).toLowerCase()}`;
    if (replies[key]) return replies[key];
    if (OF_THE_FORK.has(method)) {
      const found: Reply = record
        ? await ask(method, params)
        : { result: null };
      if (found.result) replies[key] = found;
      return found;
    }
    const reply = await once(key, () => ask(method, params));
    // Only what the chain itself says is kept: a revert, not a busy RPC.
    if (reply.error && !isOfTheChain(reply.error)) {
      reading.delete(key);
      return reply;
    }
    replies[key] = reply;
    return reply;
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(req) {
      const body = await req.json();
      const one = async (call: {
        id: unknown;
        method: string;
        params?: unknown[];
      }) => {
        const reply = await answer(call.method, call.params ?? []).catch(
          (err: Error): Reply => ({
            error: { code: -32603, message: err.message },
          }),
        );
        return { jsonrpc: "2.0", id: call.id, ...reply };
      };
      return Response.json(
        Array.isArray(body)
          ? await Promise.all(body.map(one))
          : await one(body),
      );
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    missed,
    save() {
      if (!record || !recorded) return;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Bun.gzipSync(JSON.stringify(recorded)));
    },
    stop: () => void server.stop(true),
  };
}
