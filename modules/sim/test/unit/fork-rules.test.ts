import "../setup";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createPublicClient, pad, toHex } from "viem";
import {
  anvilUrl,
  CHAIN_ID,
  getForkBlockNumber,
  loadEnv,
} from "../../../../scripts/anvil-config";
import {
  defaultGasFor,
  type ForkRules,
  fetchForkBlock,
  type SimBackendOpts,
  TX_GAS_LIMIT_CAP,
} from "../../src/lib/backend";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../src/lib/revm-backend";

const FORK_BLOCK_NUMBER = await getForkBlockNumber();

const SENDER = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const OTHER = "0x00000000000000000000000000000000000a11ce";
const CLZ_PROBE = "0x60011e60005260206000f3";
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** The slot of an Amsterdam chain's block here. */
const SLOT = 0x1234n;
const ETH_LOG_ADDRESS = "0xfffffffffffffffffffffffffffffffffffffffe";

/**
 * The runner's Anvil, seen as a chain on the given rules: an Amsterdam
 * header (its slot number and access-list hash) for "amsterdam", CLZ
 * answered for "osaka" and refused for "prague". The state is Anvil's.
 */
function chainOn(
  rules: ForkRules,
  /** What it answers to `eth_config` (EIP-7910); by default it does not
   *  know the method. */
  config?: unknown,
): { url: string; stop(): void; asked(method: string): number } {
  const asked: string[] = [];
  const answer = async (call: {
    id: number;
    method: string;
    params: any[];
  }): Promise<unknown> => {
    asked.push(call.method);
    if (call.method === "eth_config")
      return config
        ? { jsonrpc: "2.0", id: call.id, result: config }
        : {
            jsonrpc: "2.0",
            id: call.id,
            error: { code: -32601, message: "method not found" },
          };
    if (call.method === "eth_call" && call.params[0]?.data === CLZ_PROBE) {
      return rules === "prague"
        ? {
            jsonrpc: "2.0",
            id: call.id,
            error: { code: 3, message: "invalid opcode" },
          }
        : { jsonrpc: "2.0", id: call.id, result: pad(toHex(255)) };
    }
    const res = await fetch(anvilUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(call),
    }).then((r) => r.json());
    if (
      rules === "amsterdam" &&
      call.method === "eth_getBlockByNumber" &&
      res.result
    ) {
      res.result.slotNumber = toHex(SLOT);
      res.result.blockAccessListHash = pad("0x01");
    }
    return res;
  };
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json();
      const out = Array.isArray(body)
        ? await Promise.all(body.map(answer))
        : await answer(body);
      return Response.json(out);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(),
    asked: (method) => asked.filter((m) => m === method).length,
  };
}

const freshAddress = () =>
  toHex(crypto.getRandomValues(new Uint8Array(20))) as `0x${string}`;

describe("fork rules", () => {
  const chains: Record<ForkRules, { url: string; stop(): void }> = {} as never;

  beforeAll(async () => {
    await loadEnv();
    for (const rules of ["prague", "osaka", "amsterdam"] as const)
      chains[rules] = chainOn(rules);
  });
  afterAll(() => {
    for (const chain of Object.values(chains)) chain.stop();
  });

  for (const rules of ["prague", "osaka", "amsterdam"] as const) {
    it(`reads ${rules} from the forked block`, async () => {
      const block = await fetchForkBlock(
        chains[rules].url,
        BigInt(FORK_BLOCK_NUMBER),
      );
      expect(block.rules).toBe(rules);
      expect(block.defaultGas).toBe(defaultGasFor(rules, block.gasLimit));
    });
  }

  /** A node whose head is 100 when the block is asked for, and `head` when
   *  what goes with it is. */
  const moving = (head: number, history = true) => {
    const asked: [string, unknown][] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const { id, method, params } = (await request.json()) as any;
        const tag = params[method === "eth_getBlockByNumber" ? 0 : 1];
        asked.push([method, tag]);
        const at = tag === "latest" ? head : Number(tag);
        const result =
          method === "eth_getBlockByNumber"
            ? { number: "0x64", timestamp: "0x1000" }
            : method === "eth_feeHistory"
              ? history && {
                  oldestBlock: toHex(at),
                  baseFeePerBlobGas: [toHex(at * 10)],
                }
              : at === 100
                ? toHex(255, { size: 32 })
                : "0x";
        return Response.json(
          result
            ? { jsonrpc: "2.0", id, result }
            : { jsonrpc: "2.0", id, error: { code: -32601, message: "no" } },
        );
      },
    });
    return {
      url: `http://127.0.0.1:${server.port}`,
      asked,
      stop: () => server.stop(),
    };
  };

  it("reads the latest block and what goes with it at once", async () => {
    const node = moving(100);
    try {
      const block = await fetchForkBlock(node.url, "latest");
      expect(block).toMatchObject({
        number: 100n,
        blobBaseFee: 1000n,
        rules: "osaka",
      });
      expect(node.asked).toHaveLength(3);
    } finally {
      node.stop();
    }
  });

  for (const [title, head, history, fee] of [
    ["a block is added meanwhile", 101, true, 1000n],
    ["the node does not say of which block", 101, false, 1n],
  ] as const)
    it(`asks again for the block it has when ${title}`, async () => {
      const node = moving(head, history);
      try {
        expect(await fetchForkBlock(node.url, "latest")).toMatchObject({
          number: 100n,
          blobBaseFee: fee,
          rules: "osaka",
        });
        expect(node.asked.slice(3).map(([, tag]) => tag)).toEqual([
          "0x64",
          "0x64",
        ]);
      } finally {
        node.stop();
      }
    });

  it("gives a transaction the gas the chain would let it have", () => {
    expect(defaultGasFor("prague", 60_000_000n)).toBe(30_000_000n);
    expect(defaultGasFor("osaka", 60_000_000n)).toBe(TX_GAS_LIMIT_CAP);
    expect(defaultGasFor("amsterdam", 60_000_000n)).toBe(60_000_000n);
  });

  for (const [engine, create] of [
    ["revm", createRevmBackend],
    ["ethereumjs", createEthereumJSBackend],
  ] as const) {
    const backendOn = (rules: ForkRules) =>
      create({
        upstreamRpcUrl: chains[rules].url,
        blockNumber: FORK_BLOCK_NUMBER,
        chainId: CHAIN_ID,
      } satisfies SimBackendOpts);

    const send = async (rules: ForkRules) => {
      const backend = await backendOn(rules);
      await backend.handleAction({
        type: "rpc",
        method: "anvil_setBalance",
        params: [SENDER, "0xffffffffffffffffffff"],
      } as never);
      const to = freshAddress();
      const receipt = await backend.handleAction({
        from: SENDER,
        to,
        value: 7n,
        data: "0x",
      } as never);
      return { receipt, to };
    };

    it(`${engine}: an ETH transfer emits a Transfer log under Amsterdam`, async () => {
      const { receipt, to } = await send("amsterdam");
      expect(receipt?.logs).toHaveLength(1);
      const [log] = receipt!.logs;
      expect(log!.address.toLowerCase()).toBe(ETH_LOG_ADDRESS);
      expect(log!.topics).toEqual([
        TRANSFER_TOPIC,
        pad(SENDER),
        pad(to.toLowerCase() as `0x${string}`),
      ]);
      expect(BigInt(log!.data)).toBe(7n);
    });

    it(`${engine}: an ETH transfer emits nothing before Amsterdam`, async () => {
      for (const rules of ["prague", "osaka"] as const) {
        const { receipt } = await send(rules);
        expect(receipt?.logs).toEqual([]);
      }
    });

    /** The gas a transfer between accounts that exist costs. */
    const gasOf = async (
      backend: Awaited<ReturnType<typeof create>>,
      to: string,
      value: bigint,
    ) => {
      for (const account of [SENDER, OTHER])
        await backend.handleAction({
          type: "rpc",
          method: "anvil_setBalance",
          params: [account, "0xffffffffffffffffffff"],
        } as never);
      const receipt = await backend.handleAction({
        from: SENDER,
        to,
        value,
        data: "0x",
      } as never);
      return receipt!.gasUsed;
    };

    it(`${engine}: a transfer costs what the rules say (EIP-2780)`, async () => {
      for (const rules of ["prague", "osaka"] as const) {
        const backend = await backendOn(rules);
        expect(await gasOf(backend, OTHER, 0n)).toBe(21_000n);
        expect(await gasOf(backend, OTHER, 7n)).toBe(21_000n);
      }
      const backend = await backendOn("amsterdam");
      expect(await gasOf(backend, SENDER, 0n)).toBe(12_000n);
      expect(await gasOf(backend, SENDER, 7n)).toBe(12_000n);
      expect(await gasOf(backend, OTHER, 0n)).toBe(15_000n);
      expect(await gasOf(backend, OTHER, 7n)).toBe(21_000n);
    });

    /** What SLOTNUM (EIP-7843) answers in a contract of the fork. */
    const slotIn = async (backend: Awaited<ReturnType<typeof create>>) => {
      const reader = freshAddress();
      await backend.handleAction({
        type: "rpc",
        method: "anvil_setCode",
        params: [reader, "0x4b5f5260205ff3"],
      } as never);
      const client = createPublicClient({ transport: backend.transport });
      return BigInt((await client.call({ to: reader, data: "0x" })).data!);
    };

    it(`${engine}: SLOTNUM answers the forked block's slot`, async () => {
      expect(await slotIn(await backendOn("amsterdam"))).toBe(SLOT);
    });

    it(`${engine}: an explicit gas above Osaka's cap is refused, on Osaka only`, async () => {
      const sendWith = async (rules: ForkRules, gas: bigint) => {
        const backend = await backendOn(rules);
        return backend.handleAction({
          from: SENDER,
          to: freshAddress(),
          data: "0x",
          gas,
        } as never);
      };
      await expect(sendWith("osaka", TX_GAS_LIMIT_CAP + 1n)).rejects.toThrow(
        /16777217.*at most 16777216.*EIP-7825/,
      );
      for (const [rules, gas] of [
        ["osaka", TX_GAS_LIMIT_CAP],
        ["prague", TX_GAS_LIMIT_CAP + 1n],
        ["amsterdam", TX_GAS_LIMIT_CAP + 1n],
      ] as const)
        expect((await sendWith(rules, gas))?.status).toBe("success");
    });

    describe(`${engine}: a clock moved past Amsterdam's activation`, () => {
      const DAY = 86_400n;
      /** The logs of an ETH transfer after each of `waits`, on an Osaka
       *  chain that answers `eth_config` with `config`. */
      const logsAfter = async (
        waits: bigint[],
        config?: (forkedAt: bigint) => unknown,
      ) => {
        const { timestamp } = await fetchForkBlock(
          chains.osaka.url,
          BigInt(FORK_BLOCK_NUMBER),
        );
        const chain = chainOn("osaka", config?.(timestamp));
        try {
          const backend = await create({
            upstreamRpcUrl: chain.url,
            blockNumber: FORK_BLOCK_NUMBER,
            chainId: CHAIN_ID,
          });
          const rpc = (method: string, params: unknown[]) =>
            backend.handleAction({ type: "rpc", method, params } as never);
          const paid: `0x${string}`[] = [];
          const transfer = async () => {
            const to = freshAddress();
            paid.push(to);
            const receipt = await backend.handleAction({
              from: SENDER,
              to,
              value: 7n,
              data: "0x",
            } as never);
            return receipt!.logs.length;
          };
          await rpc("anvil_setBalance", [SENDER, "0xffffffffffffffffffff"]);
          const logs = [await transfer()];
          const gas = [await gasOf(backend, OTHER, 0n)];
          const before = chain.asked("eth_config");
          for (const seconds of waits) {
            await rpc("evm_increaseTime", [toHex(seconds)]);
            await rpc("anvil_mine", ["0x1"]);
            logs.push(await transfer());
            gas.push(await gasOf(backend, OTHER, 0n));
          }
          const slot = waits.length === 3 ? await slotIn(backend) : undefined;
          // What was done under the old rules is still there.
          const client = createPublicClient({ transport: backend.transport });
          for (const address of paid)
            expect(await client.getBalance({ address })).toBe(7n);
          return {
            logs,
            gas,
            before,
            asked: chain.asked("eth_config"),
            slot,
          };
        } finally {
          chain.stop();
        }
      };
      const osaka = {
        activationTime: 1,
        precompiles: { P256VERIFY: pad("0x0100", { size: 20 }) },
        systemContracts: {},
      };
      const amsterdam = (at: bigint) => ({
        ...osaka,
        activationTime: Number(at),
        systemContracts: {
          BUILDER_DEPOSIT_CONTRACT_ADDRESS:
            "0x0000bff46984e3725691fa540a8c7589300d8282",
        },
      });

      it("runs Amsterdam's rules from that time on", async () => {
        const run = await logsAfter([DAY, DAY, DAY], (forkedAt) => ({
          current: osaka,
          next: amsterdam(forkedAt + 2n * DAY),
          last: amsterdam(forkedAt + 2n * DAY),
        }));
        // The fork, one day on, the very second of the activation, after.
        expect(run.logs).toEqual([0, 0, 1, 1]);
        expect(run.gas).toEqual([21_000n, 21_000n, 15_000n, 15_000n]);
        // The forked block was before slot numbers: there is none to answer.
        expect(run.slot).toBe(0n);
        // Asked once, and only once the clock moved.
        expect(run.before).toBe(0);
        expect(run.asked).toBe(1);
      });

      it("takes a blob schedule change for what it is", async () => {
        const { logs } = await logsAfter([3n * DAY, 3n * DAY], (forkedAt) => ({
          current: osaka,
          next: { ...osaka, activationTime: Number(forkedAt + DAY) },
          last: amsterdam(forkedAt + 5n * DAY),
        }));
        expect(logs).toEqual([0, 0, 1]);
      });

      it("keeps the rules when nothing is scheduled, or the node does not say", async () => {
        const nothing = { current: osaka, next: null, last: null };
        expect((await logsAfter([99n * DAY], () => nothing)).logs).toEqual([
          0, 0,
        ]);
        expect((await logsAfter([99n * DAY])).logs).toEqual([0, 0]);
      });
    });
  }
});
