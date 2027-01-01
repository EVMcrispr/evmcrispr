import "../../setup";
import { beforeAll, describe, it } from "bun:test";
import {
  expect,
  getPublicClient,
  getTransports,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { evml } from "@evmcrispr/test-utils/evml";
import { getAddress } from "viem";
import { gnosis } from "viem/chains";

/**
 * What a script sees of the chain its fork makes, the same on every engine:
 * a block for each transaction, a clock that follows the chain's, and a
 * failed transaction that is in its block.
 */
const ALICE = "0x00000000000000000000000000000000000a11ce";
const REVERTER = "0x00000000000000000000000000000000000e1118";
/** `mark(uint256)` keeps the block's time, which `at()` returns. */
const STAMP = "0x0000000000000000000000000000000000057a39";
const STAMP_CODE = "0x36600410600f575f545f5260205ff35b425f5500";

const BLOCK = Number(await getPublicClient().getBlockNumber());
const interval = BigInt(gnosis.blockTime / 1000);

for (const using of ["revm", "ethereumjs", "rpc", "anvil"] as const)
  describe(`Sim > the chain a fork makes (${using})`, () => {
    let pinned: bigint;
    beforeAll(async () => {
      pinned = (await getPublicClient().getBlock()).number;
    });
    const simulate = (lines: string[]) =>
      evml
        .with({
          account: TEST_ACCOUNT_ADDRESS,
          chainId: gnosis.id,
          transports: getTransports(),
        })
        .script(
          [
            "load sim",
            "sim:set-balance @me 1000",
            `sim:set-code ${STAMP} ${STAMP_CODE}`,
            `sim:set-code ${REVERTER} 0x60015f555f5ffd`,
            ...lines,
          ].join("\n"),
        )
        .simulate({ using, blockNumber: BLOCK });
    const printed = (logs: string[], name: string) =>
      BigInt(logs.find((l) => l.startsWith(`${name}:`))!.split(":")[1]);

    it("gives each transaction a block, at the chain's pace, and a wait its time alone", async () => {
      const mark = `exec ${STAMP} "mark(uint256)" 1`;
      const result = await simulate([
        mark,
        `print one: @get(${STAMP} "at()(uint256)")`,
        "wait 30",
        mark,
        `print two: @get(${STAMP} "at()(uint256)")`,
        mark,
        `print three: @get(${STAMP} "at()(uint256)")`,
      ]);
      expect(result.error).to.eq(undefined);
      const [one, two, three] = ["one", "two", "three"].map((n) =>
        printed(result.logs, n),
      );
      expect(two - one).to.eq(30n + interval);
      expect(three - two).to.eq(interval);
      const { transactions, gas } = result.chains[gnosis.id];
      // The wait has a block of its own, and no transaction.
      expect(transactions.map((t) => t.blockNumber! - pinned)).to.eql([
        1n,
        3n,
        4n,
      ]);
      expect(gas.used > 0n).to.eq(true);
      expect(gas.paid).to.eq(0n);
    }, 60000);

    it("keeps a caught revert in its block, and lets the sender spend all it has", async () => {
      const result = await simulate([
        `exec ${REVERTER} "fail()" --value 7 -!> $failed`,
        `send ${ALICE} --value 1000`,
        "print left: @balance(XDAI @me)",
      ]);
      expect(result.error).to.eq(undefined);
      const { transactions } = result.chains[gnosis.id];
      expect(transactions.map((t) => t.status)).to.eql(["reverted", "success"]);
      expect(transactions.map((t) => t.blockNumber! - pinned)).to.eql([1n, 2n]);
      expect(printed(result.logs, "left")).to.eq(0n);
    }, 60000);

    it("refuses a nonce out of turn and value the sender lacks, which no script catches as a revert", async () => {
      const over = await simulate([`send ${ALICE} --value 1001`]);
      expect(over.error).to.include(getAddress(TEST_ACCOUNT_ADDRESS));
      expect(over.error).to.include("the transaction sends");
      expect(over.chains).to.eql({});
      const nonce = await simulate([
        "sim:set-nonce @me 7",
        `send ${ALICE} --value 1 --nonce 7`,
        `send ${ALICE} --value 1 --nonce 9`,
      ]);
      expect(nonce.error).to.include("is 8, and the transaction has 9");
      expect(nonce.chains[gnosis.id].transactions).to.have.length(1);
    }, 60000);

    it("charges the gas used when a transaction gives fees", async () => {
      const result = await simulate([
        "sim:set-balance @me 1e18",
        `exec ${ALICE} "ping()" --gas 1000000 --max-fee-per-gas 1000e9 --max-priority-fee-per-gas 1`,
        "print left: @balance(XDAI @me)",
      ]);
      expect(result.error).to.eq(undefined);
      const { paid } = result.chains[gnosis.id].gas;
      expect(paid > 0n).to.eq(true);
      expect(printed(result.logs, "left")).to.eq(10n ** 18n - paid);
      // Less than its limit would cost, and enough for what it uses.
      const exact = await simulate([
        `sim:set-balance @me ${paid}`,
        `exec ${ALICE} "ping()" --gas 1000000 --max-fee-per-gas 1000e9 --max-priority-fee-per-gas 1`,
        "print left: @balance(XDAI @me)",
      ]);
      expect(exact.error).to.eq(undefined);
      expect(printed(exact.logs, "left")).to.eq(0n);
      const short = await simulate([
        `sim:set-balance @me ${paid - 1n}`,
        `exec ${ALICE} "ping()" --gas 1000000 --max-fee-per-gas 1000e9 --max-priority-fee-per-gas 1`,
      ]);
      expect(short.error).to.include("cannot pay the fee");
      expect(short.chains).to.eql({});
    }, 60000);
  });
