import { describe, expect, it } from "bun:test";
import { clientFor, defineCommand, RevertError } from "@evmcrispr/sdk";
import { createPublicClient, custom, type Hex, toHex } from "viem";
import { Interpreter, ModuleRegistry } from "../../../src";
import { ReadWindow } from "../../../src/interpreter/window";

const ME = "0x1111111111111111111111111111111111111111";
const C = "0x2222222222222222222222222222222222222222";
const hashOf = (n: number) => toHex(n, { size: 32 });

/** A node whose chain grows by a block at every request. */
function node(
  options: {
    head?: number;
    reorg?: boolean;
    refuse?: (method: string, params: any[]) => Error | undefined;
  } = {},
) {
  const asked: { method: string; block: unknown }[] = [];
  let head = options.head ?? 100;
  const transport = custom(
    {
      request: async ({ method, params = [] }: any) => {
        head += 1;
        const refused = options.refuse?.(method, params);
        if (refused) throw refused;
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_getBlockByNumber") {
          const n = params[0] === "latest" ? head : Number(params[0]);
          asked.push({ method, block: params[0] });
          const replaced = options.reorg && params[0] !== "latest";
          return {
            number: toHex(n),
            hash: hashOf(replaced ? n + 1 : n),
            timestamp: toHex(n),
            transactions: params[1] ? [{ hash: hashOf(1) }] : [hashOf(1)],
          };
        }
        const at = method === "eth_getStorageAt" ? 2 : 1;
        asked.push({ method, block: params[at] });
        return method === "eth_call" ? toHex(7, { size: 32 }) : "0x7";
      },
    },
    { retryCount: 0 },
  );
  const reads = () =>
    asked
      .filter((a) => a.method !== "eth_getBlockByNumber")
      .map((a) => a.block);
  return { transport, asked, reads };
}
const clientOf = (window: ReadWindow, transport: any) =>
  createPublicClient({ transport: window.transport(1, transport) });
const refuseHash = (_method: string, params: any[]) =>
  params.some((p) => p?.blockHash)
    ? Object.assign(new Error("invalid argument 1"), { code: -32602 })
    : undefined;

describe("one block for the reads of a transaction", () => {
  it("W1: viem's default RPC shares a window across script and module reads on each chain", async () => {
    const { transport, reads } = node();
    const { request } = transport({});
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const { id, method, params } = JSON.parse(String(init.body));
      const result = await request({ method, params });
      return Response.json({ jsonrpc: "2.0", id, result });
    }) as typeof fetch;
    try {
      const interpreter = new Interpreter(new ModuleRegistry());
      const std = interpreter.getModule("std")!;
      const initial = await interpreter.getClient();
      await initial.getBalance({ address: ME });
      await initial.getCode({ address: C });
      const other = await clientFor(std, 100);
      await other.getBalance({ address: ME });
      await interpreter.switchChainId(100).getCode({ address: C });
      const live = await std.getLiveClient();
      await live.getBalance({ address: ME });
      const [mainnet, , gnosis] = reads();
      expect(mainnet).toMatchObject({ blockHash: expect.any(String) });
      expect(gnosis).toMatchObject({ blockHash: expect.any(String) });
      expect(gnosis).not.toEqual(mainnet);
      expect(reads()).toEqual([mainnet, mainnet, gnosis, gnosis, "latest"]);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("the default HTTP transport does not make an unknown chain reachable", () => {
    const registry = new ModuleRegistry();
    const chainId = Number.MAX_SAFE_INTEGER;
    expect(() => new Interpreter(registry, { chainId })).toThrow(
      /Unknown chain id/,
    );
    const interpreter = new Interpreter(registry);
    expect(() => interpreter.switchChainId(chainId)).toThrow(
      /No client available/,
    );
    return expect(interpreter.getChainId()).resolves.toBe(1);
  });

  it("W1, W2: every read of a window names one block by its hash", async () => {
    const { transport, reads, asked } = node();
    const client = clientOf(new ReadWindow(), transport);
    await Promise.all([
      client.getBalance({ address: ME }),
      client.getCode({ address: C }),
    ]);
    await client.call({ to: C, data: "0x12345678" });
    await client.getStorageAt({ address: C, slot: "0x0" });
    const [first] = reads();
    expect(first).toEqual({
      blockHash: expect.any(String),
      requireCanonical: true,
    });
    expect(reads()).toEqual([first, first, first, first]);
    expect(
      asked.filter((a) => a.method === "eth_getBlockByNumber"),
    ).toHaveLength(1);
    expect((await client.getBlock()).hash).toBe((first as any).blockHash);
    const full = await client.getBlock({ includeTransactions: true });
    expect(full.hash).toBe((first as any).blockHash);
    expect(full.transactions[0].hash).toBe(hashOf(1));
  });

  it("W2: a read that names its block keeps it", async () => {
    const { transport, reads } = node();
    const client = clientOf(new ReadWindow(), transport);
    await client.getBalance({ address: ME, blockNumber: 5n });
    await client.getBalance({ address: ME, blockTag: "pending" });
    expect(reads()).toEqual(["0x5", "pending"]);
  });

  it("W1, W3: after a send, the block is not older than the transaction's", async () => {
    const { transport, reads } = node({ head: 100 });
    const window = new ReadWindow({ retryMs: 0 });
    const client = clientOf(window, transport);
    await client.getBalance({ address: ME });
    window.close(1, 105n);
    await client.getBalance({ address: ME });
    const [before, after] = reads().map((r: any) => Number(r.blockHash));
    expect(before).toBe(101);
    expect(after).toBeGreaterThanOrEqual(105);
  });

  it("W6: a block the node lost is refused, and no other is asked for", async () => {
    const { transport, asked } = node({
      refuse: (method) =>
        method === "eth_getBalance" ? new Error("header not found") : undefined,
    });
    const client = clientOf(new ReadWindow({ retryMs: 0 }), transport);
    await expect(client.getBalance({ address: ME })).rejects.toThrow(
      /does not answer for block \d+ any more/,
    );
    expect(asked).toHaveLength(1);
  });

  it("W6: a node that still has the orphaned block must refuse its state", async () => {
    const { transport } = node({
      refuse: (_, params) =>
        params[1]?.requireCanonical
          ? new Error("hash is not currently canonical")
          : undefined,
    });
    const client = clientOf(new ReadWindow({ retryMs: 0 }), transport);
    await client.getBlock();
    await expect(client.getBalance({ address: ME })).rejects.toThrow(
      /does not answer for block 101 any more/,
    );
  });

  it("W6: a full block read refuses a replacement at the same height", async () => {
    const { transport } = node({ reorg: true });
    const client = clientOf(new ReadWindow(), transport);
    await client.getBalance({ address: ME });
    await expect(
      client.getBlock({ includeTransactions: true }),
    ).rejects.toThrow(/does not answer for block 101 any more/);
  });

  it("W6: a node that takes no hash cannot substitute another block", async () => {
    const { transport } = node({ reorg: true, refuse: refuseHash });
    const client = clientOf(new ReadWindow(), transport);
    await expect(client.getBalance({ address: ME })).rejects.toThrow(
      /does not answer for block 101 any more/,
    );
  });

  it("W2: a node that takes no hash is asked by number, and checked", async () => {
    const { transport, reads } = node({ refuse: refuseHash });
    const client = clientOf(new ReadWindow(), transport);
    await client.getBalance({ address: ME });
    await client.getBalance({ address: ME });
    expect(new Set(reads()).size).toBe(1);
    expect(reads()[0]).toMatch(/^0x/);
  });

  for (const background of [false, true]) {
    it(`only foreground polls advance the running script's block (background=${background})`, async () => {
      const { transport, reads } = node();
      const interpreter = new Interpreter(new ModuleRegistry(), {
        account: ME,
        transports: { 1: transport },
      });
      let checked = false;
      interpreter.getModule("std")!.commands.observe = defineCommand({
        name: "observe",
        args: [],
        async run(_, __, { report }) {
          const entry = report.entry({ title: "Observe" });
          const poll = () =>
            entry.poll(
              async () => {
                checked = true;
                return "stop";
              },
              { every: 1 },
            );
          if (background) entry.watch(poll);
          else {
            await poll();
            entry.done("Checked");
          }
        },
      });
      const read = `${C}::{f()(uint256)}`;
      await interpreter.interpret(
        `set $a ${read}\nobserve\nset $b ${read}`,
        async () => undefined,
      );
      expect(checked).toBe(true);
      const blocks = reads();
      expect(blocks).toHaveLength(2);
      if (background) expect(blocks[1]).toEqual(blocks[0]);
      else expect(blocks[1]).not.toEqual(blocks[0]);
    });
  }

  it("starts a separate script without the previous script's block floor", async () => {
    const { transport, asked } = node();
    const interpreter = new Interpreter(new ModuleRegistry(), {
      account: ME,
      transports: { 1: transport },
    });
    await interpreter.interpret(`exec ${C} "g()"`, async () => ({
      status: "success",
      blockNumber: 104n,
    }));
    asked.length = 0;
    await interpreter.interpret(`set $a ${C}::{f()(uint256)}`);
    expect(
      asked.filter((a) => a.method === "eth_getBlockByNumber"),
    ).toHaveLength(1);
  });

  it("reads at least the mined block after a caught revert", async () => {
    const { transport, reads } = node();
    const interpreter = new Interpreter(new ModuleRegistry(), {
      account: ME,
      transports: { 1: transport },
    });
    await interpreter.interpret(
      `exec ${C} "g()" -?!> $failed\nset $a ${C}::{f()(uint256)}`,
      async () => ({ status: "0x0", blockNumber: "0x68" }),
    );
    expect(
      BigInt((reads()[0] as { blockHash: Hex }).blockHash),
    ).toBeGreaterThanOrEqual(104n);
  });

  it("W1, W3: a script reads one block until it sends", async () => {
    const { transport, reads } = node();
    const read = `${C}::{f()(uint256)}`;
    const interpreter = new Interpreter(new ModuleRegistry(), {
      account: ME,
      transports: { 1: transport },
      onOutput: () => {},
    });
    await interpreter
      .interpret(
        `set $a ${read}\nset $b ${read}\nexec ${C} "g(uint256)" $b\nset $c ${read}`,
        async () => ({
          status: "success",
          transactionHash: hashOf(1) as Hex,
          blockNumber: 105n,
          logs: [],
        }),
      )
      .catch((error) =>
        expect(String(error)).toMatch(/is at block \d+, before/),
      );
    const [a, b] = reads() as any[];
    expect(a).toEqual(b);
  });

  for (const [what, line, result] of [
    ["a wait", "wait 1s", async () => undefined],
    [
      "a send that reverts",
      `exec ${C} "g()" -!> $failed`,
      async () => {
        throw new RevertError("Reverted", "0x");
      },
    ],
  ] as const)
    it(`W3: ${what} ends the window`, async () => {
      const { transport, reads } = node();
      const read = `${C}::{f()(uint256)}`;
      const interpreter = new Interpreter(new ModuleRegistry(), {
        account: ME,
        transports: { 1: transport },
        onOutput: () => {},
      });
      await interpreter.interpret(
        `set $a ${read}\nset $b ${read}\n${line}\nset $c ${read}`,
        result,
      );
      const [a, b, c] = reads() as any[];
      expect(a).toEqual(b);
      expect(Number(c.blockHash)).toBeGreaterThan(Number(b.blockHash));
    });

  /** What each transaction's box says of its blocks while it waits. */
  async function saidOf(script: string): Promise<string[]> {
    const { transport } = node();
    const said: string[] = [];
    let sent = 0;
    const interpreter = new Interpreter(new ModuleRegistry(), {
      account: ME,
      transports: { 1: transport },
      onOutput: () => {},
      onEntry: ({ detail }) => {
        const [status, ...blocks] = (detail ?? "").split("\n\n");
        if (status.startsWith("Waiting for wallet")) said[sent] = blocks.join();
      },
    });
    await interpreter.interpret(script, async (action) => {
      if (!("type" in action) && action.readOnly) return undefined;
      sent += 1;
      return { status: "success", transactionHash: hashOf(1), logs: [] };
    });
    return said;
  }
  const READ = `${C}::{f()(uint256)}`;
  const send = (value: string) => `exec ${C} "g(uint256)" ${value}`;
  const ONE = /^Values from block \d+ \(.* UTC\)$/;
  const OLDER =
    /^Values from block (\d+) \(.*\), and older ones from block (\d+) \(/;

  it("W5: a transaction says the block of its values before it is signed", async () => {
    expect((await saidOf(`set $a ${READ}\n${send("$a")}`))[0]).toMatch(ONE);
    expect(await saidOf(send("1"))).toEqual([""]);
  });

  it("W4, W5: and which of them are older", async () => {
    const [, second] = await saidOf(
      `set $before ${READ}\n${send("$before")}\nset $now ${READ}\nset $gain @num($now - $before)\n${send("$gain")}`,
    );
    const [, now, before] = OLDER.exec(second) ?? [];
    expect(Number(now)).toBeGreaterThan(Number(before));
  });

  it("W4: the values of one line are not those of the next, nor of another pass", async () => {
    const [, second] = await saidOf(
      `set $a ${READ}\n${send("$a")}\nset $b ${READ}\n${send("$b")}`,
    );
    expect(second).toMatch(ONE);
    const passes = await saidOf(
      `loop $i of [1 2] (\n  set $a ${READ}\n  ${send("$a")}\n)`,
    );
    expect(passes).toHaveLength(2);
    for (const said of passes) expect(said).toMatch(ONE);
  });

  it("W4: a batch and a definition come from what is inside them", async () => {
    const [, batch] = await saidOf(
      `set $a ${READ}\n${send("$a")}\nbatch (\n  set $b ${READ}\n  ${send("$a")}\n  ${send("$b")}\n)`,
    );
    expect(batch).toMatch(OLDER);
    const [call] = await saidOf(
      `def pay "$n: number" (\n  ${send("$n")}\n)\npay ${READ}`,
    );
    expect(call).toMatch(ONE);
  });
});
