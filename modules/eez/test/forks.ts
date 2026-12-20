/**
 * Local anvil forks of ChiadoX (Gnosis Chiado and its `chiadoX` rollup), one
 * per chain, for the eez tests. They read the testnets from the recordings
 * in `fixtures/` (see scripts/rpc-recording.ts), so a run calls no RPC.
 *
 * To record the testnets as they are now, from the repo root:
 *
 *   EVMCRISPR_RPC_RECORD=1 bun scripts/run-integration-tests.ts --no-cache eez
 *
 * To run on the live testnets or on another node, set EEZ_FORK_UPSTREAM_<id>
 * to its RPC.
 *
 * Each fork gets a free port of its own, so parallel runners never share
 * one, and both are stopped once every test file has run.
 */

import { join } from "node:path";
import { getTransports } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import type { Address, Hex, PublicClient, TestClient } from "viem";
import {
  createPublicClient,
  createTestClient,
  http,
  parseEther,
  toHex,
} from "viem";
import { atTestRunEnd } from "../../../scripts/anvil-config";
import { serveRecordedRpc } from "../../../scripts/rpc-recording";
import { EEZ_CHAINS } from "../src/constants";

export const L1_ID = 10200;
export const L2_ID = 699169;
/** The rollup's id in the registries (not its chain id). */
export const L2_ROLLUP_ID = EEZ_CHAINS[L2_ID].rollupId;

/** The RPC each chain is read from: the one given, or its recording. */
function rpcOf(chainId: number, name: string, testnet: string): string {
  const given = process.env[`EEZ_FORK_UPSTREAM_${chainId}`];
  if (given) return given;
  const rpc = serveRecordedRpc({
    upstream: testnet,
    file: join(import.meta.dir, "fixtures", `${name}.json.gz`),
  });
  atTestRunEnd.push(() => {
    rpc.save();
    rpc.stop();
    if (rpc.missed.length > 0)
      console.warn(
        `${rpc.missed.length} reads of ${name} are not in its recording and went to ${testnet}: record it again (see modules/eez/test/forks.ts). ${rpc.missed.slice(0, 5).join(", ")}`,
      );
  });
  return rpc.url;
}

const UPSTREAM: Record<number, string> = {
  [L1_ID]: rpcOf(L1_ID, "chiado", "https://chiadox.eez.dev/rpc/l1"),
  [L2_ID]: rpcOf(L2_ID, "chiadox", "https://chiadox.eez.dev/rpc/l2"),
};

export interface Fork {
  chainId: number;
  url: string;
  /** The RPC the fork reads from. */
  upstream: string;
  client: PublicClient;
  test: TestClient<"anvil">;
}

async function chainIdAt(url: string): Promise<number | undefined> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_chainId",
        params: [],
      }),
      signal: AbortSignal.timeout(2_000),
    });
    const json = (await res.json()) as { result?: string };
    return json.result ? Number(json.result) : undefined;
  } catch {
    return undefined;
  }
}

/** A port nothing listens on, from the system: the shared anvil's port
 *  locks are reentrant within a process, so they cannot hand out two. */
function freePort(): number {
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const { port } = server;
  server.stop(true);
  return port;
}

async function startFork(chainId: number): Promise<Fork> {
  const upstream = UPSTREAM[chainId];
  const port = freePort();
  const proc = Bun.spawn(
    ["anvil", "--fork-url", upstream, "--port", String(port), "--silent"],
    { stderr: "ignore", stdout: "ignore" },
  );
  atTestRunEnd.push(() => proc.kill());
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  // Another program (an anvil nobody claimed the port of) may answer on
  // the port: only this fork's chain id counts.
  while ((await chainIdAt(url)) !== chainId) {
    if (proc.exitCode !== null || Date.now() > deadline)
      throw new Error(`anvil fork of ${chainId} did not start on ${url}`);
    await Bun.sleep(300);
  }
  const transport = http(url, { timeout: 60_000 });
  return {
    chainId,
    url,
    upstream,
    client: createPublicClient({ transport }) as PublicClient,
    test: createTestClient({ mode: "anvil", transport }),
  };
}

/**
 * Scripts read the two chains from the same RPCs, read-only, and send
 * only inside `sim:fork`, whose node is the test run's own anvil (re-forked
 * to each chain it visits). The forks above stay out of it: a script's run
 * never resets them.
 */
export function readTestnets(): void {
  for (const [id, url] of Object.entries(UPSTREAM)) {
    process.env[`EVMCRISPR_RPC_URL_${id}`] = url;
    process.env[`EVMCRISPR_FORK_URL_${id}`] = url;
  }
}

let forks: Promise<{ l1: Fork; l2: Fork }> | undefined;

/** Both forks, started once per test process. */
export function eezForks(): Promise<{ l1: Fork; l2: Fork }> {
  forks ??= Promise.all([startFork(L1_ID), startFork(L2_ID)]).then(
    ([l1, l2]) => ({ l1, l2 }),
  );
  return forks;
}

/** Give `address` native currency on a fork. */
export async function fund(
  fork: Fork,
  address: Address,
  amount = parseEther("100"),
): Promise<void> {
  await fork.test.request({
    method: "anvil_setBalance",
    params: [address, toHex(amount)],
  } as any);
}

/** `contract Value { uint256 public value; function setValue(uint256 v) external { value = v; } }` (solc 0.8.28). */
export const VALUE_BYTECODE: Hex =
  "0x6080604052348015600e575f5ffd5b506101268061001c5f395ff3fe6080604052348015600e575f5ffd5b50600436106030575f3560e01c80633fa4f2451460345780635524107714604e575b5f5ffd5b603a6066565b60405160459190608a565b60405180910390f35b606460048036038101906060919060ca565b606b565b005b5f5481565b805f8190555050565b5f819050919050565b6084816074565b82525050565b5f602082019050609b5f830184607d565b92915050565b5f5ffd5b60ac816074565b811460b5575f5ffd5b50565b5f8135905060c48160a5565b92915050565b5f6020828403121560dc5760db60a1565b5b5f60e78482850160b8565b9150509291505056fea2646970667358221220b15584687b4b94cba9d00a825b2e5854daaa6a6565b46a29c873db5c1a304c3964736f6c634300081c0033";

/** The default account of an anvil fork, funded on both. */
export const USER: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

/** Send a transaction from any account on a fork, impersonated, and wait
 *  for it. Returns the receipt. */
export async function sendAs(
  fork: Fork,
  from: Address,
  tx: { to?: Address; data?: Hex; value?: bigint },
) {
  await fork.test.request({
    method: "anvil_impersonateAccount",
    params: [from],
  } as any);
  const hash = (await fork.client.request({
    method: "eth_sendTransaction",
    params: [
      {
        from,
        ...(tx.to && { to: tx.to }),
        data: tx.data ?? "0x",
        value: toHex(tx.value ?? 0n),
        gas: toHex(5_000_000n),
      },
    ],
  } as any)) as Hex;
  return fork.client.waitForTransactionReceipt({ hash });
}

/** `Value`'s runtime code, for `sim:set-code`. */
export const VALUE_RUNTIME: Hex = `0x${VALUE_BYTECODE.slice(2 + 0x1c * 2)}`;

/** Deploy a fresh `Value` on a fork. */
export async function deployValue(fork: Fork): Promise<Address> {
  const receipt = await sendAs(fork, USER, { data: VALUE_BYTECODE });
  if (!receipt.contractAddress) throw new Error("Value deployment failed");
  return receipt.contractAddress;
}

// Every test file imports this one: scripts read the testnets from here on.
readTestnets();

/** The testnets, read-only: what a script outside `sim:fork` reads. */
export const l1: PublicClient = createPublicClient({
  transport: http(process.env[`EVMCRISPR_RPC_URL_${L1_ID}`]),
}) as PublicClient;
export const l2: PublicClient = createPublicClient({
  transport: http(process.env[`EVMCRISPR_RPC_URL_${L2_ID}`]),
}) as PublicClient;

/** An interpreter acting as USER on `chainId`, reading through the RPCs
 *  set when it is made. */
export function runner(chainId: number, onLog?: (message: string) => void) {
  const evm = new Interpreter(evml.registry, {
    account: USER,
    transports: getTransports(),
    ...(onLog && { onLog }),
  });
  evm.switchChainId(chainId);
  return evm;
}

/** The error `run` fails with, or undefined when it succeeds. */
export async function failure(
  run: Promise<unknown>,
): Promise<Error | undefined> {
  return run.then(
    () => undefined,
    (err: Error) => err,
  );
}
