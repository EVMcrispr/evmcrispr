import { afterEach, describe, expect, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import { type Address, createPublicClient, type Hex, pad, toHex } from "viem";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../src/lib/revm-backend";
import { stubNode } from "../fixtures/stub-node";

const EOA = "0x1111111111111111111111111111111111111111";
// With one word of data, returns that slot. With two, stores the second at
// the first, and reverts when the second is 0xdead (after storing it).
const STORE = "0x2222222222222222222222222222222222222222";
const STORE_CODE =
  "0x604036146013576000355460005260206000f35b6020356000355560203561dead14602657005b60006000fd";
const OTHER = "0x3333333333333333333333333333333333333333";
const AMSTERDAM = 0x2000;

const word = (n: number | bigint) => pad(toHex(n)).slice(2);
const store = (slot: number, value: number): Action =>
  ({ from: EOA, to: STORE, data: `0x${word(slot)}${word(value)}` }) as Action;
const rpc = (method: string, ...params: unknown[]): Action =>
  ({ type: "rpc", method, params }) as Action;

let node: ReturnType<typeof stubNode> | undefined;
afterEach(() => node?.stop());

for (const [name, create] of [
  ["revm", createRevmBackend],
  ["ethereumjs", createEthereumJSBackend],
] as const)
  describe(`backend snapshots (${name})`, () => {
    async function start() {
      node = stubNode({
        [EOA]: { balance: 10n ** 18n, nonce: 3 },
        [STORE]: { code: STORE_CODE, storage: { "0x1": 5n, "0x7": 70n } },
      });
      const stop = new AbortController();
      const backend = await create({
        upstreamRpcUrl: node.url,
        chainId: 31337,
        signal: stop.signal,
      });
      const client = createPublicClient({
        transport: (o) => backend.transport({ ...o, retryCount: 0 }),
        cacheTime: 0,
      });
      const slot = async (n: number) =>
        BigInt(
          (await client.getStorageAt({ address: STORE, slot: toHex(n) })) ?? 0,
        );
      const state = async () => ({
        balance: await client.getBalance({ address: OTHER }),
        code: await client.getCode({ address: OTHER }),
        nonce: await client.getTransactionCount({ address: EOA }),
        slots: [await slot(1), await slot(2)],
        block: await client.getBlockNumber(),
        time: (await client.getBlock()).timestamp,
      });
      const run = (...actions: Action[]) =>
        actions.reduce<Promise<unknown>>(
          (before, a) => before.then(() => backend.handleAction(a)),
          Promise.resolve(),
        );
      return { backend, client, slot, state, run, stop };
    }

    const changes = [
      store(1, 11),
      store(2, 12),
      { from: EOA, to: OTHER as Address, value: 100n } as Action,
      rpc("x_setCode", OTHER, "0x6001"),
      rpc("x_setStorageAt", STORE, toHex(2), `0x${word(13)}`),
      rpc("evm_increaseTime", "0x64"),
      rpc("x_mine", "0x2"),
    ];

    it("undoes what changed after it and keeps what changed before", async () => {
      const { backend, state, run } = await start();
      await run(
        store(1, 9),
        rpc("x_setBalance", OTHER, "0x5"),
        rpc("evm_increaseTime", "0xa"),
        rpc("x_mine"),
      );
      const before = await state();
      expect(before).toMatchObject({
        balance: 5n,
        nonce: 4,
        slots: [9n, 0n],
        block: 101n,
        time: 4106n,
      });
      const restore = await backend.snapshot();
      await run(...changes);
      expect(await state()).toMatchObject({
        balance: 105n,
        code: "0x6001",
        nonce: 7,
        slots: [11n, 13n],
        block: 103n,
        time: 4206n,
      });
      await restore();
      expect(await state()).toEqual(before);
      // A write over the restored state starts from it.
      await run(store(2, 1));
      expect((await state()).slots).toEqual([9n, 1n]);
    });

    it("forgets the blocks mined after it", async () => {
      const { backend, client, run } = await start();
      await run(rpc("x_mine"));
      const restore = await backend.snapshot();
      await run(rpc("evm_increaseTime", "0x64"), rpc("x_mine", "0x2"));
      await restore();
      await run(rpc("evm_increaseTime", "0x1"), rpc("x_mine", "0x3"));
      await expect(client.getBlock({ blockNumber: 103n })).rejects.toThrow();
      expect((await client.getBlock({ blockNumber: 101n })).timestamp).toBe(
        4096n,
      );
    });

    it("gives the same transaction the same hash after it is restored", async () => {
      const { backend } = await start();
      const restore = await backend.snapshot();
      const trial = await backend.handleAction(store(2, 1));
      await restore();
      const actual = await backend.handleAction(store(2, 1));
      expect(actual?.transactionHash).toBe(trial!.transactionHash);
    });

    it("nests, and an outer one discards the inner", async () => {
      const { backend, slot, run } = await start();
      const outer = await backend.snapshot();
      await run(store(1, 21));
      const inner = await backend.snapshot();
      await run(store(1, 22));
      await inner();
      expect(await slot(1)).toBe(21n);
      const open = await backend.snapshot();
      await run(store(1, 23));
      await outer();
      expect(await slot(1)).toBe(5n);
      await run(store(1, 24));
      // Nothing is left for these to put back.
      await open();
      await inner();
      await outer();
      expect(await slot(1)).toBe(24n);
    });

    it("is restored after a call that reverted", async () => {
      const { backend, slot, run, state } = await start();
      await run(store(1, 9));
      const before = await state();
      const restore = await backend.snapshot();
      await run(store(2, 1));
      await expect(run(store(1, 0xdead))).rejects.toThrow();
      expect([await slot(1), await slot(2)]).toEqual([9n, 1n]);
      await restore();
      expect(await state()).toEqual(before);
    });

    it("survives and is restored after a call the node fails", async () => {
      const { backend, state, run, slot } = await start();
      await run(store(1, 9));
      const before = await state();
      const restore = await backend.snapshot();
      await run(store(2, 1));
      node!.failing.add(6n);
      await expect(run(store(6, 1))).rejects.toThrow("no such slot");
      expect([await slot(1), await slot(2)]).toEqual([9n, 1n]);
      await restore();
      expect(await state()).toEqual(before);
    });

    it("can be restored after a cancelled call, asking the node nothing", async () => {
      const { backend, run, stop } = await start();
      const restore = await backend.snapshot();
      await run(store(2, 1));
      const reached = new Promise<void>((resolve) =>
        node!.silent.set(6n, resolve),
      );
      const stuck = backend.handleAction(store(6, 1));
      await reached;
      stop.abort();
      await expect(stuck).rejects.toThrow("Execution cancelled");
      node!.asked.length = 0;
      await restore();
      expect(node!.asked).toEqual([]);
    });

    it("reads a slot first read after it the same once restored", async () => {
      const { backend, slot, run } = await start();
      await run(store(1, 9));
      const restore = await backend.snapshot();
      expect(await slot(7)).toBe(70n);
      await run(store(7, 71), store(1, 10));
      await restore();
      expect([await slot(7), await slot(1)]).toEqual([70n, 9n]);
      await run(store(7, 72));
      expect(await slot(7)).toBe(72n);
    });

    it("puts back the rules the clock had passed", async () => {
      // CLZ (EIP-7939) runs from Osaka: the stub has it only from Amsterdam.
      const { backend, client, run } = await start();
      const clz = () => client.call({ data: "0x60011e60005260206000f3" });
      await expect(clz()).rejects.toThrow();
      node!.answers.eth_config = {
        next: {
          activationTime: AMSTERDAM,
          systemContracts: { BUILDER_DEPOSIT_CONTRACT_ADDRESS: OTHER },
        },
      };
      const restore = await backend.snapshot();
      await run(rpc("evm_increaseTime", toHex(AMSTERDAM)));
      expect((await clz()).data as Hex).toBe(pad("0xff"));
      await restore();
      await expect(clz()).rejects.toThrow();
    });
  });
