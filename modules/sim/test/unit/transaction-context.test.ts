import { afterEach, describe, expect, it } from "bun:test";
import type { Action } from "@evmcrispr/sdk";
import {
  type Address,
  concatHex,
  createPublicClient,
  type Hex,
  numberToHex,
  pad,
  size,
  slice,
} from "viem";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../src/lib/revm-backend";
import { stubNode } from "../fixtures/stub-node";

// The calls of one transaction run one by one through `simContext` must do
// what a contract making them in one call does, on both in-process backends.
// The first two contracts are those of docs/evml/execution-design-audit.md.

const at = (byte: number) => `0x${numberToHex(byte).slice(2).repeat(20)}`;
const EOA = at(0x11) as Address;
const OTHER = at(0x12) as Address;
const TARGET = at(0x22) as Address;
const WRAPPER = at(0x33) as Address;
const STORE = at(0x44) as Address;
const DELEGATE = at(0x45) as Address;
const FORWARD = at(0x46) as Address;
const FULL = at(0x55) as Address;
const EMPTY = at(0x56) as Address;
const WRITES_FULL = at(0x57) as Address;
const WRITES_EMPTY = at(0x58) as Address;
const FACTORY = at(0x59) as Address;

const TARGET_CODE =
  "0x3615600e57602a5f5d60075f55005b5f5c5f525a6080525f546020525a60a052336040523260605260c05ff3";
const WRAPPER_CODE =
  "0x5f5f60015f5f7322222222222222222222222222222222222222225af15060c05f5f5f5f7322222222222222222222222222222222222222225af15060c05ff3";

/** A contract that runs the code listed under the size of its calldata. */
function bySize(...codes: string[]): Hex {
  let entry = codes.length * 8 + 1;
  let head = "";
  for (const [i, code] of codes.entries()) {
    const to = numberToHex(entry, { size: 2 }).slice(2);
    head += `3660${numberToHex(i, { size: 1 }).slice(2)}1461${to}57`;
    entry += 1 + code.length / 2;
  }
  return `0x${head}00${codes.map((c) => `5b${c}`).join("")}`;
}
const READ = "5f5c5f5260205ff3"; // return tload(0)
const STORE_CODE = bySize(
  READ,
  "602a5f5d00", // 1: tload(0) = 42
  `5f5f60035f5f305af150${READ}`, // 2: calls itself with 3 bytes, then reads
  "60635f5d60095f555f5ffd", // 3: overwrites both stores and reverts
  "325f523360205260405ff3", // 4: return origin, caller
  "5f5c606401600155325f5500", // 5: slot 1 = tload(0) + 100, slot 0 = origin
);
const forward = (op: string) =>
  `0x365f5f37${op}3d5f5f3e3d5ff3` as Hex; /* returns what STORE returns */
// Stores the word it is given at slot 0; returns the gas between two samples.
const SSTORE_CODE = "0x5a5f355f555a90035f5260205ff3";
/** What the samples hold besides SSTORE. */
const AROUND = 9n;
/** Writes the values one after the other in `to`; returns each call's gas. */
const writer = (to: Address, values: number[]): Hex =>
  concatHex([
    ...values.map(
      (v, i) =>
        `0x60${numberToHex(v, { size: 1 }).slice(2)}5f52602061${numberToHex(0x100 + i * 32, { size: 2 }).slice(2)}60205f5f73${to.slice(2)}5af150` as Hex,
    ),
    `0x61${numberToHex(values.length * 32, { size: 2 }).slice(2)}610100f3`,
  ]);
// Creates a contract holding 7 wei that selfdestructs to the origin.
const FACTORY_CODE = "0x696132ff5f526002601ef35f52600a60166007f05f5260205ff3";

const VALUES = [0, 5, 7, 0, 0, 5];

const word = (n: number | bigint) => pad(numberToHex(n));
const words = (data: Hex) =>
  Array.from({ length: size(data) / 32 }, (_, i) =>
    BigInt(slice(data, i * 32, i * 32 + 32)),
  );
const as = (a: Address) => BigInt(a);

let node: ReturnType<typeof stubNode> | undefined;
afterEach(() => node?.stop());

for (const [name, create] of [
  ["revm", createRevmBackend],
  ["ethereumjs", createEthereumJSBackend],
] as const)
  describe(`one transaction's calls (${name})`, () => {
    async function start(head = {}) {
      node = stubNode({
        [EOA]: { balance: 10n ** 18n },
        [OTHER]: { balance: 10n ** 18n },
        [TARGET]: { code: TARGET_CODE },
        [WRAPPER]: { code: WRAPPER_CODE },
        [STORE]: { code: STORE_CODE },
        [DELEGATE]: {
          code: forward(`5f5f365f73${STORE.slice(2)}5af450`),
        },
        [FORWARD]: {
          code: forward(`5f5f365f5f73${STORE.slice(2)}5af150`),
        },
        [FULL]: { code: SSTORE_CODE, storage: { "0x0": 5n } },
        [EMPTY]: { code: SSTORE_CODE },
        [WRITES_FULL]: { code: writer(FULL, VALUES) },
        [WRITES_EMPTY]: { code: writer(EMPTY, VALUES) },
        [FACTORY]: { balance: 7n, code: FACTORY_CODE },
      });
      Object.assign(node.head, head);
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
      const open = (from = EOA, to = WRAPPER) => {
        const sim = backend.simContext!({ from, to });
        const call = (
          to: Address,
          data: Hex = "0x",
          {
            caller = WRAPPER,
            ...rest
          }: { caller?: Address; codeAddress?: Address; value?: bigint } = {},
        ) =>
          sim.call({
            caller,
            to,
            data,
            value: 0n,
            gas: 1_000_000n,
            isStatic: false,
            ...rest,
          });
        const read = async (...args: Parameters<typeof call>) => {
          const result = await call(...args);
          expect(result.error).toBeUndefined();
          return words(result.returnData);
        };
        return { sim, call, read };
      };
      const storage = async (address: Address, slot: number) =>
        BigInt(
          (await client.getStorageAt({ address, slot: numberToHex(slot) })) ??
            0,
        );
      return { backend, client, open, storage, stop };
    }

    const probe = ([
      transient,
      stored,
      caller,
      origin,
      before,
      after,
    ]: bigint[]) => ({
      transient,
      stored,
      caller,
      origin,
      gas: before - after,
    });
    const SEEN = {
      transient: 42n,
      stored: 7n,
      caller: as(WRAPPER),
      origin: as(EOA),
      gas: 128n,
    };

    describe("the audit's probe", () => {
      it("the whole wrapper, as a transaction's only call", async () => {
        const { client, open } = await start();
        const direct = await client.call({ account: EOA, to: WRAPPER });
        expect(probe(words(direct.data!))).toEqual(SEEN);
        const { sim, read } = open();
        await sim.checkpoint();
        expect(probe(await read(WRAPPER, "0x", { caller: EOA }))).toEqual(SEEN);
        await sim.revert();
      });

      it("the wrapper's two calls, one by one", async () => {
        const { open } = await start();
        const { sim, read } = open();
        await sim.checkpoint();
        await read(TARGET, "0x01");
        expect(probe(await read(TARGET))).toEqual(SEEN);
        // Looking twice at the same boundary changes nothing.
        for (const _ of [1, 2]) {
          await sim.checkpoint();
          expect(probe(await read(TARGET))).toEqual(SEEN);
          await sim.revert();
        }
        await sim.revert();
      });

      it("the first call rolled back before the read", async () => {
        const { open } = await start();
        const { sim, read } = open();
        await sim.checkpoint();
        await sim.checkpoint();
        await read(TARGET, "0x01");
        expect(sim.isWarm(TARGET)).toBe(true);
        await sim.revert();
        expect(sim.isWarm(TARGET)).toBe(false);
        const cold = { ...SEEN, transient: 0n, stored: 0n, gas: 2128n };
        expect(probe(await read(TARGET))).toEqual(cold);
        await sim.revert();
      });

      it("the read alone", async () => {
        const { open } = await start();
        const { sim, read } = open();
        await sim.checkpoint();
        expect(probe(await read(TARGET))).toEqual({
          ...SEEN,
          transient: 0n,
          stored: 0n,
          gas: 2128n,
        });
        await sim.revert();
      });
    });

    it("a nested frame that reverts gives back what it overwrote", async () => {
      const { open } = await start();
      const { sim, call, read } = open();
      await sim.checkpoint();
      await read(STORE, "0x01");
      expect(await read(STORE, "0x0202")).toEqual([42n]);
      // And so does a whole call that reverts, and a host checkpoint.
      expect((await call(STORE, "0x030303")).success).toBe(false);
      expect(await read(STORE)).toEqual([42n]);
      await sim.checkpoint();
      await read(DELEGATE, "0x01");
      await sim.commit();
      expect(await read(DELEGATE)).toEqual([42n]);
      await sim.revert();
    });

    it("runs another contract's code as an account's own", async () => {
      const { client, open, storage } = await start();
      const { sim, read } = open();
      const as_ = { caller: EOA, codeAddress: STORE };
      await sim.checkpoint();
      await read(WRAPPER, "0x01", as_);
      expect(await read(WRAPPER, "0x", as_)).toEqual([42n]);
      expect(await read(STORE)).toEqual([0n]);
      // Its caller is who called the account.
      expect(await read(WRAPPER, "0x04040404", as_)).toEqual([
        as(EOA),
        as(EOA),
      ]);
      await read(WRAPPER, "0x0505050505", as_);
      // What the chain is asked meanwhile is as the transaction leaves it.
      expect(await storage(WRAPPER, 1)).toBe(142n);
      await read(STORE, "0x", { caller: EOA, value: 5n });
      expect(await client.getBalance({ address: STORE })).toBe(5n);
      await sim.commit();
      expect(await storage(WRAPPER, 1)).toBe(142n);
      expect(await storage(STORE, 1)).toBe(0n);
    });

    it("a delegatecall uses its caller's store, a call the callee's", async () => {
      const { open } = await start();
      const { sim, read } = open();
      await sim.checkpoint();
      await sim.checkpoint();
      await read(DELEGATE, "0x01");
      expect(await read(DELEGATE)).toEqual([42n]);
      expect(await read(STORE)).toEqual([0n]);
      await sim.revert();
      expect(await read(DELEGATE)).toEqual([0n]);
      await read(FORWARD, "0x01");
      expect(await read(STORE)).toEqual([42n]);
      expect(await read(FORWARD)).toEqual([42n]);
      expect(await read(DELEGATE)).toEqual([0n]);
      await sim.revert();
    });

    it("the origin stays the sender's as the callers change", async () => {
      const { open } = await start();
      const { sim, read } = open();
      await sim.checkpoint();
      for (const caller of [EOA, WRAPPER, OTHER])
        expect(await read(STORE, "0x04040404", { caller })).toEqual([
          as(EOA),
          as(caller),
        ]);
      expect(await read(FORWARD, "0x04040404")).toEqual([as(EOA), as(FORWARD)]);
      await sim.revert();
    });

    it("the block's next transaction starts empty, with its own sender", async () => {
      const { client, open, storage } = await start();
      const block = await client.getBlockNumber();
      const first = open();
      await first.sim.checkpoint();
      await first.read(STORE, "0x01");
      await first.sim.commit();
      const second = open(OTHER);
      await second.sim.checkpoint();
      expect(second.sim.isWarm(STORE)).toBe(false);
      expect(await second.read(STORE)).toEqual([0n]);
      await second.read(STORE, "0x0505050505");
      await second.sim.commit();
      expect(await storage(STORE, 1)).toBe(100n);
      expect(await storage(STORE, 0)).toBe(as(OTHER));
      expect(await client.getBlockNumber()).toBe(block);
    });

    it("transactions sent whole start empty too", async () => {
      const { backend, storage } = await start();
      const send = (from: Address, data: Hex) =>
        backend.handleAction({ from, to: STORE, data } as Action);
      await send(EOA, "0x01");
      await send(OTHER, "0x0505050505");
      expect(await storage(STORE, 1)).toBe(100n);
      expect(await storage(STORE, 0)).toBe(as(OTHER));
      await expect(send(EOA, "0x030303")).rejects.toThrow();
      await send(EOA, "0x0505050505");
      expect(await storage(STORE, 1)).toBe(100n);
    });

    for (const [what, writes, each, costs, refunds] of [
      [
        "a slot that held 5",
        WRITES_FULL,
        FULL,
        [5000n, 100n, 2900n, 100n, 100n, 100n],
        [4800n, -2000n, 0n, 4800n, 0n, -2000n],
      ],
      [
        "an empty slot",
        WRITES_EMPTY,
        EMPTY,
        [2200n, 20000n, 100n, 100n, 100n, 20000n],
        [0n, 0n, 0n, 19900n, 0n, 0n],
      ],
    ] as const) {
      it(`writes to ${what} cost the same one by one (EIP-2200)`, async () => {
        const { open } = await start();
        const { sim, call } = open();
        await sim.checkpoint();
        const whole = await call(writes, "0x", { caller: EOA });
        expect(words(whole.returnData).map((g) => g - AROUND)).toEqual([
          ...costs,
        ]);
        await sim.revert();

        await sim.checkpoint();
        const parts = [];
        for (const value of VALUES) parts.push(await call(each, word(value)));
        expect(parts.map((p) => words(p.returnData)[0] - AROUND)).toEqual([
          ...costs,
        ]);
        expect(parts.map((p) => p.gasRefund)).toEqual([...refunds]);
        expect(whole.gasRefund).toBe(
          refunds.reduce<bigint>((a, b) => a + b, 0n),
        );
        await sim.revert();
      });
    }

    it("a new slot costs the same one by one from Amsterdam (EIP-8037)", async () => {
      // A header with a slot number is Amsterdam's.
      const { open } = await start({ slotNumber: "0x5" });
      const { sim, call } = open();
      await sim.checkpoint();
      await sim.checkpoint();
      const whole = await call(WRITES_EMPTY, "0x", { caller: EOA });
      await sim.revert();
      const costs = [];
      for (const value of VALUES)
        costs.push(words((await call(EMPTY, word(value))).returnData)[0]);
      await sim.commit();
      expect(costs).toEqual(words(whole.returnData));
      expect(costs.map((g) => g - AROUND)).toEqual([
        2100n,
        108020n,
        100n,
        100n,
        100n,
        108020n,
      ]);
    });

    it("a rollback gives back the writes, their refunds and the original", async () => {
      const { open } = await start();
      const { sim, call } = open();
      const clear = async () => {
        const { returnData, gasRefund } = await call(FULL, word(0));
        return [words(returnData)[0] - AROUND, gasRefund];
      };
      await sim.checkpoint();
      for (const _ of [1, 2]) {
        await sim.checkpoint();
        expect(await clear()).toEqual([5000n, 4800n]);
        await sim.revert();
      }
      expect(await clear()).toEqual([5000n, 4800n]);
      await sim.checkpoint();
      // Restores the original: takes back the clearing's refund.
      expect((await call(FULL, word(5))).gasRefund).toBe(-2000n);
      await sim.revert();
      expect(await clear()).toEqual([100n, 0n]);
      await sim.commit();
      // The next transaction's original is what this one left.
      await sim.checkpoint();
      expect(words((await call(FULL, word(5))).returnData)[0] - AROUND).toBe(
        22100n,
      );
      await sim.revert();
    });

    it("nothing of a failed transaction is left", async () => {
      const { open, storage, backend } = await start();
      const { sim, call, read } = open();
      await sim.checkpoint();
      await read(STORE, "0x01");
      await read(FULL, word(9));
      await sim.checkpoint();
      node!.failing.add(0n);
      await expect(call(TARGET)).rejects.toThrow("no such slot");
      node!.failing.clear();
      // It has ended: undoing it is allowed, going on with it is not.
      await sim.revert();
      await sim.revert();
      await expect(call(STORE)).rejects.toThrow("no such slot");
      await expect(sim.commit()).rejects.toThrow("no such slot");
      expect(await storage(FULL, 0)).toBe(5n);
      const next = open(OTHER);
      await next.sim.checkpoint();
      expect(next.sim.isWarm(STORE)).toBe(false);
      expect(await next.read(STORE)).toEqual([0n]);
      await next.sim.revert();
      await backend.handleAction({
        from: EOA,
        to: STORE,
        data: "0x0505050505",
      } as Action);
      expect(await storage(STORE, 1)).toBe(100n);
    });

    it("a cancelled transaction ends, wherever it was", async () => {
      for (const interrupt of [true, false]) {
        const { open, stop, backend } = await start();
        const before = await backend.snapshot();
        const { sim, call, read } = open();
        await sim.checkpoint();
        await read(STORE, "0x01");
        const reached = new Promise<void>((r) => node!.silent.set(0n, r));
        const stuck = interrupt ? call(TARGET) : undefined;
        stuck?.catch(() => {});
        if (interrupt) await reached;
        stop.abort();
        await expect(stuck ?? call(STORE)).rejects.toThrow(
          "Execution cancelled",
        );
        await sim.revert();
        // Ended: a snapshot is refused while a transaction is open.
        await (await backend.snapshot())();
        await before();
        node!.stop();
      }
    });

    it("a contract is new for the whole transaction that creates it", async () => {
      const { client, open } = await start();
      const created = async (read: ReturnType<typeof open>["read"]) =>
        pad(numberToHex((await read(FACTORY))[0]), { size: 20 });
      const code = (address: Address) => client.getCode({ address });
      // One call creates it, the next destroys it (EIP-6780).
      const { sim, read, call } = open();
      await sim.checkpoint();
      const gone = await created(read);
      expect(await code(gone)).toBe("0x32ff");
      await sim.checkpoint();
      await call(gone);
      await sim.commit();
      await sim.commit();
      expect(await code(gone)).toBeUndefined();
      expect(await client.getBalance({ address: EOA })).toBe(10n ** 18n + 7n);
      // Another transaction only takes its balance.
      await sim.checkpoint();
      await sim.setBalance(FACTORY, 7n);
      const kept = await created(read);
      await sim.commit();
      await sim.checkpoint();
      await call(kept);
      await sim.commit();
      expect(await code(kept)).toBe("0x32ff");
      expect(await client.getBalance({ address: EOA })).toBe(10n ** 18n + 14n);
    });

    it("reads see the open transaction and leave it alone", async () => {
      const { client, open, storage, backend } = await start();
      const { sim, call, read } = open();
      await sim.checkpoint();
      await read(STORE, "0x01");
      await call(FULL, word(0));
      expect(await storage(FULL, 0)).toBe(0n);
      // Its own transaction: cold, and without the transient store.
      const seen = await client.call({ account: OTHER, to: STORE });
      expect(words(seen.data!)).toEqual([0n]);
      const gas = await client.call({
        account: OTHER,
        to: FULL,
        data: word(5),
      });
      expect(words(gas.data!)[0] - AROUND).toBe(22100n);
      expect(sim.isWarm(FORWARD)).toBe(false);
      expect(await read(STORE)).toEqual([42n]);
      expect((await call(FULL, word(5))).gasRefund).toBe(-2000n);
      // One transaction at a time, and no change under it.
      for (const change of [
        () => backend.handleAction({ from: EOA, to: STORE } as Action),
        () => backend.snapshot(),
        () => open().sim.checkpoint(),
      ])
        await expect(change()).rejects.toThrow("is open");
      expect(await read(STORE)).toEqual([42n]);
      await sim.commit();
      await expect(sim.commit()).rejects.toThrow("No open checkpoint");
    });

    it("keeps what it changed when it ends, and only then", async () => {
      const { client, open, storage } = await start();
      const { sim, read, call } = open();
      const nonce = () => client.getTransactionCount({ address: EOA });
      await sim.checkpoint();
      await sim.setNonce(EOA, 4n);
      await sim.setBalance(OTHER, 5n);
      expect(sim.isWarm(OTHER)).toBe(false);
      await sim.checkpoint();
      await sim.setNonce(EOA, 9n);
      await sim.setBalance(OTHER, 6n);
      await read(TARGET, "0x01");
      expect(await nonce()).toBe(9);
      await sim.revert();
      expect(await nonce()).toBe(4);
      expect(await client.getBalance({ address: OTHER })).toBe(5n);
      await call(FULL, word(3));
      await sim.warm(OTHER);
      expect(sim.isWarm(OTHER)).toBe(true);
      // More than the caller has: the call fails, the transaction goes on.
      expect(
        (await call(STORE, "0x", { caller: OTHER, value: 6n })).success,
      ).toBe(false);
      await call(STORE, "0x", { caller: OTHER, value: 2n });
      await sim.commit();
      expect(await nonce()).toBe(4);
      expect(await storage(FULL, 0)).toBe(3n);
      expect(await storage(TARGET, 0)).toBe(0n);
      expect(await client.getBalance({ address: OTHER })).toBe(3n);
      expect(await client.getBalance({ address: STORE })).toBe(2n);
    });

    it("starts with the sender, the recipient and the precompiles warm", async () => {
      const { open } = await start();
      const { sim } = open();
      await sim.checkpoint();
      const warm = [EOA, WRAPPER, pad("0x04", { size: 20 })];
      expect(warm.map((a) => sim.isWarm(a))).toEqual([true, true, true]);
      expect(sim.isWarm(OTHER)).toBe(false);
      await sim.revert();
    });
  });
