import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { SimOpcode } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk/host";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { concatHex, type Hex, numberToHex } from "viem";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../src/lib/revm-backend";

let node: LocalNode;
beforeAll(async () => {
  node = await startNode();
});
afterAll(() => node?.kill());

const caller = "0x1000000000000000000000000000000000000001";
const to = "0x2000000000000000000000000000000000000002";
const recipient = "0x3000000000000000000000000000000000000003";
const frame = {
  caller,
  to,
  gas: 100_000n,
  data: "0x",
  isStatic: false,
  value: 0n,
  schedule: "proof",
  stateGas: 183_600n,
} as const;
const word = (n: bigint) => numberToHex(n, { size: 32 });
const read: SimOpcode = {
  opcode: 0xb4,
  name: "READ",
  pops: 3,
  memory: { offsetOperand: 1, lengthOperand: 2, minLength: 66, maxLength: 130 },
  run({ memory, isStatic, operands: [verifier, , length] }) {
    return {
      push:
        isStatic &&
        verifier === 7n &&
        memory === `0xab${"00".repeat(Number(length!) - 1)}`
          ? 1n
          : 0n,
    };
  },
};

for (const [prefix, create] of [
  ["ethereumjs", createEthereumJSBackend],
  ["revm", createRevmBackend],
] as const) {
  describe(`${prefix} frame bridge`, () => {
    async function fork(runtime: Hex, slot?: bigint) {
      const backend = await create({
        chainId: 31337,
        upstreamRpcUrl: node.url,
      });
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [to, runtime],
      });
      if (slot !== undefined)
        await backend.handleAction({
          type: "rpc",
          method: `${prefix}_setStorageAt`,
          params: [to, word(0n), word(slot)],
        });
      return () =>
        backend.simContext!(
          {
            type: "module",
            module: "probe",
            kind: "frame",
            chainId: 31337,
            from: to,
            data: {},
            description: {
              title: "",
              detail: "",
              meta: "",
              steps: [],
              notes: [],
            },
          },
          { report: silentReport },
        );
    }

    async function host(runtime: Hex, slot?: bigint) {
      const context = await fork(runtime, slot);
      const sim = context();
      await sim.setBalance(caller, 10n);
      await sim.checkpoint();
      return sim;
    }

    for (const [length, msize, gas] of [
      ["42", 96n, 57n],
      ["82", 160n, 69n],
    ] as const) {
      it(`reads a padded slice at offset five with length 0x${length} in a static frame`, async () => {
        // MSTORE8(5,0xab), READ(7,5,length), return MSIZE and the answer.
        const sim = await host(
          `0x60ab60055360${length}60056007b4595f5260205260405ff3`,
        );
        const result = await sim.withOpcodes([read], () =>
          sim.call({ ...frame, isStatic: true }),
        );
        expect(result.returnData).toBe(concatHex([word(msize), word(1n)]));
        // 12 to write, 9 to push, 12/18 to read, 6/12 to expand, 18 to return.
        expect(result.gasUsed).toBe(gas);
      });
    }

    const max = `7f${"ff".repeat(32)}`;
    for (const length of ["6041", "6083", max]) {
      it(`skips memory for invalid length ${length.slice(0, 4)} even at the maximum offset`, async () => {
        const sim = await host(`0x${length}${max}6007b400`);
        const op: SimOpcode = {
          ...read,
          run: ({ memory }) =>
            memory === undefined ? { push: 0n } : { fail: "unexpected memory" },
        };
        const result = await sim.withOpcodes([op], () =>
          sim.call({ ...frame, gas: 12n }),
        );
        expect(result.success).toBe(true);
        expect(result.gasUsed).toBe(12n);
      });
    }

    for (const [length, offset, gas] of [
      ["41", "6005", 11n], // Cannot pay even the base cost.
      ["42", "6005", 29n], // One short after copy and expansion.
      ["42", max, 29n],
      ["42", "63ffffffff", 29n],
    ] as const) {
      it(`halts before the callback with ${gas} gas and offset instruction ${offset.slice(0, 4)}`, async () => {
        const sim = await host(`0x60${length}${offset}6007b400`);
        let asked = false;
        const op: SimOpcode = {
          ...read,
          run: () => {
            asked = true;
            return { push: 0n };
          },
        };
        const result = await sim.withOpcodes([op], () =>
          sim.call({ ...frame, gas }),
        );
        expect(result.success).toBe(false);
        expect(result.gasUsed).toBe(gas);
        expect(asked).toBe(false);
      });
    }

    it("bounds memory even when a host gives more gas than a transaction can have", async () => {
      const sim = await host("0x6042624000006007b400");
      const result = await sim.withOpcodes([read], () =>
        sim.call({ ...frame, gas: 40_000_000n }),
      );
      expect(result.success).toBe(false);
    });

    it("supports two-gas introspection, the default cost and zero-cost returns", async () => {
      const sim = await host("0xb0b1aa");
      const result = await sim.withOpcodes(
        [
          {
            opcode: 0xb0,
            name: "TWO",
            pops: 0,
            baseGas: 2,
            run: () => ({ push: 1n }),
          },
          { opcode: 0xb1, name: "THREE", pops: 0, run: () => ({ push: 2n }) },
          {
            opcode: 0xaa,
            name: "END",
            pops: 2,
            baseGas: 0,
            run: () => ({ return: { offset: 0n, size: 0n } }),
          },
        ],
        () => sim.call(frame),
      );
      expect(result.gasUsed).toBe(5n);
    });

    it("exposes GASPRICE and the frame caller as ORIGIN without taking fees", async () => {
      const sim = await host("0x3a5f523260205260405ff3");
      expect((await sim.call({ ...frame, gasPrice: 123n })).returnData).toBe(
        concatHex([word(123n), word(BigInt(caller))]),
      );
      expect(await sim.getBalance(caller)).toBe(10n);
    });

    it("accepts the largest unsigned 128-bit gas price and rejects values outside the range", async () => {
      const sim = await host("0x3a5f5260205ff3");
      const max = (1n << 128n) - 1n;
      expect((await sim.call({ ...frame, gasPrice: max })).returnData).toBe(
        word(max),
      );
      for (const gasPrice of [max + 1n, -1n]) {
        await expect(sim.call({ ...frame, gasPrice })).rejects.toThrow(
          /gas price/i,
        );
      }
    });

    it("rejects a retired gas schedule before dispatch or value transfer", async () => {
      const sim = await host("0xb000");
      let dispatched = false;
      const probe: SimOpcode = {
        opcode: 0xb0,
        name: "PROBE",
        pops: 0,
        run() {
          dispatched = true;
          return { push: 1n };
        },
      };
      await expect(
        sim.withOpcodes([probe], () =>
          // @ts-expect-error A stale JavaScript caller can still pass this.
          sim.call({ ...frame, schedule: "hegota", value: 1n }),
        ),
      ).rejects.toThrow(/schedule/i);
      expect(dispatched).toBe(false);
      expect(sim.isWarm(caller)).toBe(false);
      expect(sim.isWarm(to)).toBe(false);
      expect(await sim.getBalance(caller)).toBe(10n);
      expect(await sim.getBalance(to)).toBe(0n);

      // An ordinary call can still use the module opcode and trace its result.
      const result = await sim.withOpcodes([probe], () =>
        sim.call({ ...frame, schedule: undefined, observe: [0x00] }),
      );
      expect(result.steps).toEqual([
        { index: 1, opcode: 0x00, address: to, stack: [1n] },
      ]);
    });

    it("undoes entry warming when a frame fails before dispatch", async () => {
      const sim = await host(`0x73${recipient.slice(2)}3100`);
      await sim.checkpoint();
      sim.warm(recipient);
      await sim.revert();
      expect(sim.isWarm(recipient)).toBe(false);
      expect((await sim.call(frame)).gasUsed).toBe(3003n);
    });

    it("rolls back explicit warmth across nested checkpoints without a call", async () => {
      const sim = await host("0x00");
      sim.warm(caller);
      await sim.checkpoint();
      sim.warm(to);
      await sim.checkpoint();
      sim.warm(recipient);
      await sim.revert();
      expect(sim.isWarm(recipient)).toBe(false);
      expect(sim.isWarm(to)).toBe(true);
      await sim.checkpoint();
      sim.warm(recipient);
      await sim.commit();
      expect(sim.isWarm(recipient)).toBe(true);
      await sim.revert();
      expect(sim.isWarm(caller)).toBe(true);
      expect(sim.isWarm(to)).toBe(false);
      expect(sim.isWarm(recipient)).toBe(false);
    });

    it("shares warm accounts and slots between proof-schedule calls", async () => {
      const sim = await host(`0x73${recipient.slice(2)}315f5400`);
      expect((await sim.call(frame)).gasUsed).toBe(5105n);
      expect(sim.isWarm(recipient)).toBe(true);
      expect((await sim.call(frame)).gasUsed).toBe(205n);
    });

    it("resets account and slot warmth between committed actions on one fork", async () => {
      const context = await fork(`0x73${recipient.slice(2)}315f5400`);
      for (let i = 0; i < 2; i++) {
        const sim = context();
        await sim.checkpoint();
        expect(sim.isWarm(recipient)).toBe(false);
        expect((await sim.call(frame)).gasUsed).toBe(5105n);
        expect((await sim.call(frame)).gasUsed).toBe(205n);
        await sim.commit();
      }
    });

    it("uses the last committed slot as the next action's original value", async () => {
      // SSTORE(0, CALLDATALOAD(0)). A new transaction clearing the slot
      // pays the first-write price and earns the clearing refund.
      const context = await fork("0x5f355f5500");
      const first = context();
      await first.checkpoint();
      expect((await first.call({ ...frame, data: word(1n) })).gasUsed).toBe(
        12107n,
      );
      await first.commit();
      const second = context();
      await second.checkpoint();
      const result = await second.call(frame);
      expect(result.gasRefund).toBe(11616n);
      expect(result.gasUsed).toBe(12107n);
      await second.commit();
    });

    it("does not disturb open checkpoints when preparing the next action", async () => {
      const context = await fork(`0x73${recipient.slice(2)}315f5400`);
      const first = context();
      await first.checkpoint();
      await first.checkpoint();
      await first.call(frame);
      const second = context();
      second.warm(caller);
      expect(second.isWarm(caller)).toBe(true);
      expect(second.isWarm(recipient)).toBe(false);
      expect(first.isWarm(caller)).toBe(false);
      expect((await first.call(frame)).gasUsed).toBe(205n);
      await first.revert();
      expect(first.isWarm(recipient)).toBe(false);
      await first.commit();
      await second.checkpoint();
      expect(second.isWarm(caller)).toBe(true);
      expect((await second.call(frame)).gasUsed).toBe(5105n);
      await second.commit();
    });

    it("preserves an outer checkpoint when a nested context closes", async () => {
      const context = await fork("0x00");
      const outer = context();
      await outer.checkpoint();
      outer.warm(recipient);
      const inner = context();
      await inner.checkpoint();
      await inner.revert();
      await context().call(frame);
      expect(outer.isWarm(recipient)).toBe(true);
      await outer.revert();
      expect(outer.isWarm(recipient)).toBe(false);
    });

    it("starts overlapping actions cold without an explicit checkpoint", async () => {
      const context = await fork(`0x73${recipient.slice(2)}315f5400`);
      const [a, b] = await Promise.all([
        context().call(frame),
        context().call(frame),
      ]);
      expect([a.gasUsed, b.gasUsed]).toEqual([5105n, 5105n]);
    });

    it("keeps an unwarmed caller cold until the contract reads it", async () => {
      // ORIGIN, BALANCE, STOP. The entry point is not a transaction sender.
      const sim = await host("0x323100");
      expect((await sim.call(frame)).gasUsed).toBe(3002n);
      expect(sim.isWarm(caller)).toBe(true);
      expect((await sim.call(frame)).gasUsed).toBe(102n);
      const untouched = await host("0x00");
      await untouched.call(frame);
      expect(untouched.isWarm(caller)).toBe(false);
      await untouched.call({ ...frame, to: recipient });
      expect(untouched.isWarm(caller)).toBe(false);
    });

    it("discards accesses on both a failed call and a reverted checkpoint", async () => {
      const code = `0x73${recipient.slice(2)}315f54` as const;
      const failed = await host(`${code}5f5ffd`);
      expect((await failed.call(frame)).success).toBe(false);
      expect(failed.isWarm(recipient)).toBe(false);
      const sim = await host(code);
      sim.warm(caller);
      await sim.checkpoint();
      await sim.call(frame);
      expect(sim.isWarm(recipient)).toBe(true);
      await sim.revert();
      expect(sim.isWarm(caller)).toBe(true);
      expect(sim.isWarm(recipient)).toBe(false);
      expect((await sim.call(frame)).gasUsed).toBe(5105n);
    });

    it("prices cold storage writes and clearing refunds under proof rules", async () => {
      const sim = await host("0x5f5f5500", 1n);
      const result = await sim.call(frame);
      expect(result.gasUsed).toBe(12104n);
      expect(result.gasRefund).toBe(11616n);
      await sim.revert();
    });

    it("reuses a restored slot's state gas within a proof frame", async () => {
      // SSTORE slot 0 to 1, 0, 2. At most one state charge is outstanding.
      const sim = await host("0x60015f555f5f5560025f5500");
      const limit = { ...frame, stateGas: 97_920n };
      expect(await sim.call(limit)).toMatchObject({
        success: true,
        stateGasUsed: 97_920n,
      });
    });

    it("returns a reverting subcall's state charges to its proof frame", async () => {
      // CALL self with one byte. Child writes slot 0 and reverts. Parent
      // ignores that failure and writes slot 1 with the same state budget.
      const sim = await host(
        "0x366014575f5f60015f5f305af1506001600155005b60015f555f5ffd",
      );
      expect(await sim.call({ ...frame, stateGas: 97_920n })).toMatchObject({
        success: true,
        stateGasUsed: 97_920n,
      });
    });

    it("cannot spend an earlier frame's storage refill", async () => {
      // Write slot 0 in the first frame. The next frame writes slot 1,
      // clears slot 0, then tries to reuse that credit for slot 2.
      const sim = await host(
        "0x3660095760015f55005b60016001555f5f55600160025500",
      );
      const limit = { ...frame, stateGas: 97_920n };
      expect((await sim.call(limit)).success).toBe(true);
      expect(await sim.call({ ...limit, data: "0x01" })).toMatchObject({
        success: false,
        stateGasUsed: 0n,
      });
      expect(
        await sim.call({ ...frame, data: "0x01", stateGas: 195_840n }),
      ).toMatchObject({
        success: true,
        stateGasUsed: 195_840n,
      });
    });

    it("charges 12000 for CREATE and 9000 net plus cold access for value CALL", async () => {
      const create = await host("0x5f5f5ff000");
      expect((await create.call(frame)).gasUsed).toBe(12006n);
      // PUSH0 x 4, PUSH1 1, PUSH20 recipient, PUSH0, CALL, STOP
      const send = await host(`0x5f5f5f5f600173${recipient.slice(2)}5ff100`);
      const result = await send.call({ ...frame, value: 1n });
      expect(result.gasUsed).toBe(12016n);
      expect(result.stateGasUsed).toBe(183600n);
    });

    it("accepts value at a code-only recipient with an empty state pool", async () => {
      const sim = await host("0x00");
      const result = await sim.call({ ...frame, value: 1n, stateGas: 0n });
      expect(result.success).toBe(true);
      expect(result.stateGasUsed).toBe(0n);
    });

    it("charges state gas for creating a transfer recipient exactly once", async () => {
      const sim = await host("0x00");
      const transfer = {
        ...frame,
        to: recipient,
        value: 1n,
        transferLogs: true,
      } as const;
      const created = await sim.call(transfer);
      expect(created.success).toBe(true);
      expect(created.stateGasUsed).toBe(183600n);
      expect(created.logs).toHaveLength(1);
      const existing = await sim.call({ ...transfer, stateGas: 0n });
      expect(existing.success).toBe(true);
      expect(existing.stateGasUsed).toBe(0n);
      expect(await sim.getBalance(recipient)).toBe(2n);
    });

    for (const stateGas of [0n, 183_600n]) {
      it(`reverts an unaffordable transfer before charging from a pool of ${stateGas}`, async () => {
        const sim = await host("0x00");
        const result = await sim.call({
          ...frame,
          to: recipient,
          value: 11n,
          transferLogs: true,
          stateGas,
          observe: [0x00],
        });
        expect(result).toMatchObject({
          success: false,
          gasUsed: 0n,
          stateGasUsed: 0n,
          logs: [],
          steps: [],
          returnData: "0x",
        });
        expect(result.error).toMatch(/revert/i);
        expect(await sim.getBalance(caller)).toBe(10n);
        expect(await sim.getBalance(recipient)).toBe(0n);
      });
    }

    it("halts a transfer one state gas short without moving value or logging", async () => {
      const sim = await host("0x00");
      const result = await sim.call({
        ...frame,
        to: recipient,
        value: 1n,
        transferLogs: true,
        stateGas: 183599n,
        observe: [0x00],
      });
      expect(result.steps).toEqual([]);
      expect(result.success).toBe(false);
      expect(result.gasUsed).toBe(frame.gas);
      expect(result.stateGasUsed).toBe(0n);
      expect(result.logs).toEqual([]);
      expect(await sim.getBalance(caller)).toBe(10n);
      expect(await sim.getBalance(recipient)).toBe(0n);
    });
  });
}
