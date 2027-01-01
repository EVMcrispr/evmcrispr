import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import type { ActionOutcome } from "@evmcrispr/sdk";
import {
  createOffchainOverlay,
  readPhrase,
  readStages,
} from "@evmcrispr/sdk/host";
import {
  encodeAbiParameters,
  type Hex,
  keccak256,
  type PublicClient,
  toHex,
} from "viem";
import type Safe from "../../src";
import { proposalReading } from "../../src/utils/follow";

const SAFE = "0x1111111111111111111111111111111111111111" as const;
const HASH = `0x${"ab".repeat(32)}` as Hex;
const OTHER = `0x${"cd".repeat(32)}` as Hex;
const SUCCESS = keccak256(toHex("ExecutionSuccess(bytes32,uint256)"));
const FAILURE = keccak256(toHex("ExecutionFailure(bytes32,uint256)"));
const EXEC_TX = `0x${"ee".repeat(32)}` as Hex;

interface FakeLog {
  removed?: boolean;
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  transactionHash: Hex;
}

/** An L1-style Safe < 1.4.1 event: the hash sits in data, not topics. */
const log = (
  topic: Hex,
  hash: Hex,
  blockNumber: bigint,
  address: Hex = SAFE,
): FakeLog => ({
  address,
  topics: [topic],
  data: encodeAbiParameters(
    [{ type: "bytes32" }, { type: "uint256" }],
    [hash, 0n],
  ),
  blockNumber,
  transactionHash: EXEC_TX,
});

let chain: {
  head: bigint;
  /** Heads answered by the next polls, before settling on `head`. */
  heads: bigint[];
  /** How many blocks ahead of the block asked the node's state answers. */
  stateLead: bigint;
  /** Block at which the Safe's nonce moved past the proposal's. */
  usedAt: bigint;
  logs: FakeLog[];
  /** Logs of blocks at or above this are not indexed yet. */
  indexedBelow: bigint;
  maxRange: bigint;
  getLogsCalls: number;
  receipts: Map<
    string,
    { logs: FakeLog[]; transactionHash?: Hex; status?: string }
  >;
};
let service: { isExecuted: boolean; transactionHash: Hex | null };
let fetchSpy: ReturnType<typeof spyOn>;

const client = {
  getBlockNumber: async () => chain.heads.shift() ?? chain.head,
  readContract: async ({ blockNumber }: { blockNumber: bigint }) =>
    blockNumber + chain.stateLead >= chain.usedAt ? 6n : 5n,
  getLogs: async ({
    fromBlock,
    toBlock,
  }: {
    fromBlock: bigint;
    toBlock: bigint;
  }) => {
    chain.getLogsCalls++;
    if (toBlock - fromBlock + 1n > chain.maxRange)
      throw new Error("block range too large");
    return chain.logs.filter(
      (l) =>
        l.blockNumber >= fromBlock &&
        l.blockNumber <= toBlock &&
        l.blockNumber < chain.indexedBelow,
    );
  },
  getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
    const receipt = chain.receipts.get(hash);
    if (!receipt) throw new Error("receipt not found");
    return receipt;
  },
};

const module = {
  getClient: async () => client,
  // Nothing is simulated here: the service is the only queue.
  offchain: createOffchainOverlay(),
  getConfigBinding: (key: string) =>
    key === "serviceUrl" ? "http://service.test" : undefined,
} as unknown as Safe;

/** Reads the proposal as a task does, and gives how it ended. */
const follow = async (fromBlock: bigint, chainId = 100) => {
  const links: Record<string, string> = {};
  let outcome: ActionOutcome | undefined;
  const { read } = proposalReading(module, {
    chainId,
    safe: SAFE,
    safeTxHash: HASH,
    nonce: 5n,
    fromBlock,
  });
  const next = read(undefined, client as unknown as PublicClient);
  const ended = await readStages(
    {
      update: (update) => void Object.assign(links, update.links),
      poll: async (step) => {
        for (let i = 0; i < 20; i++) {
          const result = await Promise.resolve(step()).catch(() => "continue");
          if (result === "stop") return;
          // Blocks keep coming between polls, like on a live chain.
          chain.indexedBelow = chain.head + 1n;
        }
        throw new Error("follower never stopped");
      },
    },
    {
      read: async () => {
        const stage = await next();
        return { ...stage, detail: await readPhrase(stage.detail, module) };
      },
      before: 0,
      total: 1,
      onStage: (stage) => {
        outcome = stage.outcome;
      },
    },
  );
  return {
    outcome,
    ended: { state: ended?.end, detail: ended?.detail, links },
  };
};

beforeEach(() => {
  chain = {
    head: 110n,
    heads: [],
    stateLead: 0n,
    usedAt: 105n,
    logs: [],
    indexedBelow: 1_000_000n,
    maxRange: 2_000n,
    getLogsCalls: 0,
    receipts: new Map(),
  };
  service = { isExecuted: false, transactionHash: null };
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    (async () =>
      new Response(
        JSON.stringify({
          confirmations: [],
          confirmationsRequired: 1,
          ...service,
        }),
      )) as unknown as typeof fetch,
  );
});

afterEach(() => {
  fetchSpy.mockRestore();
});

describe("Safe > utils > proposalReading", () => {
  it("reports an execution whose inner call failed as reverted", async () => {
    chain.logs = [log(FAILURE, HASH, 105n)];
    const { outcome, ended } = await follow(100n);
    expect(outcome?.kind).toBe("reverted");
    expect(ended.state).toBe("failed");
    expect(ended.detail).toBe(
      `Executed but reverted in [${EXEC_TX}](https://gnosisscan.io/tx/${EXEC_TX})`,
    );
  });

  it("links the full execution hash on the chain explorer", async () => {
    chain.logs = [log(SUCCESS, HASH, 105n)];
    const { ended } = await follow(100n);
    expect(ended.state).toBe("done");
    expect(ended.detail).toBe(
      `Executed in [${EXEC_TX}](https://gnosisscan.io/tx/${EXEC_TX})`,
    );
    expect(ended.links.Transaction).toBe(`https://gnosisscan.io/tx/${EXEC_TX}`);
  });

  it("shows the full execution hash on a chain without an explorer", async () => {
    chain.logs = [log(SUCCESS, HASH, 105n)];
    const { ended } = await follow(100n, 987_654_321);
    expect(ended.detail).toBe(`Executed in ${EXEC_TX}`);
    expect(ended.links.Transaction).toBeUndefined();
  });

  it("finds an execution mined after the block the nonce was read at", async () => {
    // The node answers a read pinned to block 104 with the state of 105,
    // where the execution landed in between (anvil does for its head, and
    // so can a load-balanced RPC): the nonce is seen used one block early.
    chain.logs = [log(SUCCESS, HASH, 105n)];
    chain.heads = [104n];
    chain.head = 105n;
    chain.stateLead = 1n;
    const { outcome, ended } = await follow(100n);
    expect(outcome).toEqual({ kind: "confirmed", receipt: EXEC_TX });
    expect(ended.state).toBe("done");
  });

  it("ignores the Safe's events when another contract emitted them", async () => {
    // An RPC that ignores the address filter returns any contract's
    // ExecutionSuccess for this hash; only the Safe's own proves it.
    chain.logs = [
      log(SUCCESS, HASH, 105n, "0x2222222222222222222222222222222222222222"),
    ];
    const { outcome } = await follow(100n);
    expect(outcome).toEqual({
      kind: "replaced",
      reason: "Replaced by another transaction at nonce 5",
    });
  });

  it("does not conclude replaced while the RPC's log index lags", async () => {
    chain.logs = [log(SUCCESS, HASH, 105n)];
    // The nonce read sees block 105, getLogs does not yet.
    chain.indexedBelow = 105n;
    const { outcome, ended } = await follow(100n);
    expect(outcome).toEqual({ kind: "confirmed", receipt: EXEC_TX });
    expect(ended.state).toBe("done");
  });

  it("trusts the service's execution hash once its receipt proves it", async () => {
    service = { isExecuted: true, transactionHash: EXEC_TX };
    chain.indexedBelow = 0n; // getLogs never sees anything.
    chain.receipts.set(EXEC_TX, { logs: [log(SUCCESS, HASH, 105n)] });
    const { outcome } = await follow(100n);
    expect(outcome).toEqual({ kind: "confirmed", receipt: EXEC_TX });
  });

  it("does not confirm a removed execution or a truncated event", async () => {
    chain.logs = [
      { ...log(SUCCESS, HASH, 105n), removed: true },
      { ...log(SUCCESS, HASH, 105n), data: HASH },
    ];
    expect((await follow(100n)).outcome?.kind).toBe("replaced");
  });

  it("accepts a complete execution event with an indexed proposal hash", async () => {
    chain.logs = [
      {
        ...log(SUCCESS, HASH, 105n),
        topics: [SUCCESS, HASH],
        data: encodeAbiParameters([{ type: "uint256" }], [0n]),
      },
    ];
    expect((await follow(100n)).outcome?.kind).toBe("confirmed");
  });

  it("rejects inconsistent receipts when the service points to an execution", async () => {
    service = { isExecuted: true, transactionHash: EXEC_TX };
    const event = log(SUCCESS, HASH, 105n);
    for (const receipt of [
      { logs: [event], transactionHash: OTHER },
      { logs: [event], status: "reverted" },
      { logs: [{ ...event, transactionHash: OTHER }] },
      { logs: [{ ...event, removed: true }] },
    ]) {
      chain.receipts.set(EXEC_TX, receipt);
      expect((await follow(100n)).outcome?.kind).toBe("replaced");
    }
  });

  it("searches a long gap in bounded windows", async () => {
    chain.head = 20_000n;
    chain.usedAt = 19_000n;
    chain.logs = [log(SUCCESS, HASH, 19_000n)];
    const { outcome } = await follow(4_000n);
    expect(outcome).toEqual({ kind: "confirmed", receipt: EXEC_TX });
  });

  it("does not search the same windows again on the next poll", async () => {
    chain.head = 20_000n;
    chain.usedAt = 19_000n;
    await follow(4_000n);
    const calls = chain.getLogsCalls;
    // Eight windows cover the gap once; later polls recheck only the last.
    expect(calls).toBeLessThan(12);
  });

  it("reports replaced when another transaction used the nonce", async () => {
    chain.logs = [log(SUCCESS, OTHER, 105n)];
    const { outcome, ended } = await follow(100n);
    expect(outcome).toEqual({
      kind: "replaced",
      reason: "Replaced by another transaction at nonce 5",
    });
    expect(ended.state).toBe("failed");
  });
});
