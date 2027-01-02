import "../setup";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { addNative, defineModule, defineRelay } from "@evmcrispr/sdk";
import { evml } from "@evmcrispr/test-utils/evml";
import { type Address, http, zeroAddress } from "viem";
import { stubNode } from "../fixtures/stub-node";
import {
  deliver,
  EMITTER,
  EMITTER_BYTECODE,
  FAKE_TOPIC,
} from "../fixtures/test-bridge";

// A module says what works outside the chain for its protocol, and the
// simulation finds its work in the receipts, whoever sent the transaction.

const FROM: Address = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const PAID: Address = "0x3333333333333333333333333333333333333333";
const word = (n: bigint) => n.toString(16).padStart(64, "0");

const node = stubNode({
  [FROM]: { balance: 10n ** 19n },
  [EMITTER]: { code: EMITTER_BYTECODE as `0x${string}` },
});
afterAll(() => node.stop());

let fetched = 0;
const seen: number[] = [];
beforeEach(() => {
  seen.length = 0;
});
const payer = defineRelay({
  id: "payer",
  name: "Payer",
  events: () => [{ topic: FAKE_TOPIC, address: EMITTER }],
  async recognize(module, log, { srcChainId, txLogs }) {
    if (log.data === `0x${word(404n)}`) throw new Error("no such shape");
    expect(module.name).toBe("paid");
    seen.push(txLogs.indexOf(log));
    return { dstChainId: srcChainId };
  },
  deliver: async (_module, log) => [addNative(PAID, BigInt(log.data))],
});
evml.use({
  name: "paid",
  load: async () => ({
    default: defineModule({
      name: "paid",
      commands: {
        deliver: {
          load: async () => ({ default: deliver }),
          description: "Deliver",
        },
      },
      relays: async () => {
        fetched++;
        return [payer];
      },
    }),
  }),
} as never);
const simulate = (using: "revm" | "ethereumjs", ...lines: string[]) =>
  evml
    .with({ account: FROM, chainId: 100, transports: { 100: http(node.url) } })
    .script(lines.join("\n"))
    .simulate({ using });
const pay = (n: bigint) => `send ${EMITTER} --data 0x${word(n)}`;
const holds = (n: bigint) =>
  `sim:expect @bool(@balance(${zeroAddress} ${PAID}) == ${n})`;

for (const using of ["revm", "ethereumjs"] as const)
  describe(`a relay (${using})`, () => {
    it("finds its work in a transaction no command of its module sent", async () => {
      const result = await simulate(
        using,
        "load sim",
        "load paid",
        pay(5n),
        pay(6n),
        holds(0n),
        "paid:deliver",
        holds(11n),
        "paid:deliver",
        holds(11n),
      );
      expect(result.error).toBeUndefined();
      expect(seen).toEqual([0, 0]);
    });

    it("finds none when its module is not loaded, and its code is not fetched", async () => {
      fetched = 0;
      const result = await simulate(using, "load sim", pay(5n), holds(0n));
      expect(result.error).toBeUndefined();
      expect(fetched).toBe(0);
      expect(seen).toEqual([]);
    });

    it("says so when it cannot read an event, and the run goes on", async () => {
      const result = await simulate(
        using,
        "load sim",
        "load paid",
        pay(404n),
        pay(5n),
        "paid:deliver",
        holds(5n),
      );
      expect(result.error).toBeUndefined();
      expect(result.logs.join("\n")).toContain("no such shape");
    });

    it("keeps what it did in a fork inside this one there", async () => {
      const result = await simulate(
        using,
        "load sim",
        "load paid",
        pay(5n),
        "sim:fork (",
        pay(6n),
        "paid:deliver",
        holds(11n),
        ")",
        holds(0n),
        "paid:deliver",
        holds(5n),
      );
      expect(result.error).toBeUndefined();
    });
  });
