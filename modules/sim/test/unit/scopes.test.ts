import "../setup";
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { isTransactionAction } from "@evmcrispr/sdk";
import { evml } from "@evmcrispr/test-utils/evml";
import { http } from "viem";
import { stubNode } from "../fixtures/stub-node";

// A simulation is one session: the script as it is written runs in its root,
// and each `sim:fork` in it is a scope of its own inside that one.

const FROM = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const ALICE = "0x00000000000000000000000000000000000a11ce";
const BOB = "0x0000000000000000000000000000000000000b0b";
const CAROL = "0x0000000000000000000000000000000000ca401e";

const rich = { [FROM]: { balance: 10n ** 19n } };
const gnosis = stubNode(rich);
const mainnet = stubNode(rich);
afterAll(() => {
  gnosis.stop();
  mainnet.stop();
});
beforeEach(() => {
  gnosis.asked.length = 0;
  mainnet.asked.length = 0;
});

const tag = evml.with({
  account: FROM,
  chainId: 100,
  transports: { 100: http(gnosis.url), 1: http(mainnet.url) },
});

const to = (actions: readonly unknown[]) =>
  actions
    .filter((a) => isTransactionAction(a as never))
    .map((a) => (a as { to: string }).to.toLowerCase());

for (const using of ["revm", "ethereumjs"] as const) {
  const simulate = async (script: string) => {
    const result = await tag.script(script).simulate({ using });
    if (result.error) throw new Error(result.error);
    return result;
  };

  describe(`simulation scopes (${using})`, () => {
    const forkedAt = (node: typeof mainnet) =>
      node.asked
        .filter(({ method }) => method === "eth_getBlockByNumber")
        .map(({ params }) => params[0])[0];

    it("a host's block is of the chain the script is on, not of another", async () => {
      const see = `  sim:expect @bool(@balance(0x0000000000000000000000000000000000000000 ${ALICE}) == 0)`;
      const other = `load sim\nsim:fork --on mainnet (\n${see}\n)`;
      await tag.script(other).simulate({ using, blockNumber: 50 });
      expect(forkedAt(mainnet)).not.toBe("0x32");
      mainnet.asked.length = 0;
      const own = `load sim\nswitch mainnet\nsim:fork (\n${see}\n)`;
      await tag.script(own).simulate({ using, blockNumber: 50 });
      expect(forkedAt(mainnet)).toBe("0x32");
    });

    it("a fork of another chain starts at its own block after this one changed", async () => {
      const result = await simulate(
        [
          "load sim",
          `send ${ALICE} --value 1`,
          "sim:fork --on mainnet --block-number 100 (",
          `  send ${BOB} --value 2`,
          "  switch gnosis",
          `  sim:expect @bool(@balance(0x0000000000000000000000000000000000000000 ${ALICE}) == 1)`,
          ")",
          "switch mainnet",
          `sim:expect @bool(@balance(0x0000000000000000000000000000000000000000 ${BOB}) == 0)`,
        ].join("\n"),
      );
      expect(to(result.forks[0].actions)).toContain(BOB);
      expect(
        mainnet.asked.filter(
          ({ method, params }) =>
            method === "eth_getBlockByNumber" && params[0] === "0x64",
        ).length,
      ).toBeGreaterThan(0);
    });

    it("gives each scope the actions it ran itself", async () => {
      for (const [load, fork] of [
        ["load sim", "sim:fork"],
        ["load sim [fork>try]", "try"],
      ]) {
        const result = await simulate(
          [
            load,
            `send ${ALICE} --value 1`,
            `${fork} (`,
            `  send ${BOB} --value 2`,
            ")",
            `send ${CAROL} --value 3`,
          ].join("\n"),
        );
        expect(to(result.actions)).toEqual([ALICE, CAROL]);
        expect(result.forks).toHaveLength(1);
        expect(to(result.forks[0].actions)).toEqual([BOB]);
        expect(result.forks[0].forks).toEqual([]);
      }
    });

    it("gives a fork in a loop one result each time", async () => {
      const result = await simulate(
        [
          "load sim",
          `loop $who of [${ALICE} ${BOB}] (`,
          "  sim:fork (",
          "    send $who --value 1",
          "  )",
          ")",
        ].join("\n"),
      );
      expect(result.actions).toEqual([]);
      expect(result.forks.map((f) => to(f.actions))).toEqual([[ALICE], [BOB]]);
    });

    it("starts a fork from what the simulation around it changed, and undoes the fork's own changes", async () => {
      const result = await simulate(
        [
          "load sim",
          `send ${ALICE} --value 1e18`,
          "sim:fork (",
          `  set $inherited @balance(XDAI ${ALICE})`,
          `  send ${ALICE} --value 1e18`,
          `  set $inside @balance(XDAI ${ALICE})`,
          ")",
          `print $inherited $inside @balance(XDAI ${ALICE})`,
        ].join("\n"),
      );
      const printed = result.logs.join("\n");
      expect(printed).toContain(
        "100000000000000000020000000000000000001000000000000000000",
      );
    });

    it("counts gas by chain and by who pays it, suggestions or not", async () => {
      const result = await simulate(
        [
          `send ${ALICE} --value 1`,
          `switch mainnet`,
          `send ${BOB} --value 1`,
          `switch gnosis`,
          `send ${CAROL} --value 1`,
        ].join("\n"),
      );
      expect(Object.keys(result.chains).sort()).toEqual(["1", "100"]);
      expect(result.chains[100].transactions).toHaveLength(2);
      expect(result.chains[1].transactions).toHaveLength(1);
      expect(result.chains[100].gas.used).toBe(42000n);
      expect(result.chains[100].gas.paid).toBe(0n);
      const [[payer, gas]] = Object.entries(result.chains[100].gas.byPayer);
      expect(payer.toLowerCase()).toBe(FROM);
      expect(gas).toEqual({ used: 42000n, paid: 0n });
    });

    it("starts no fork of its own around a script that is only forks", async () => {
      const result = await simulate(
        [
          "load sim",
          `sim:fork --using revm (\n  send ${ALICE} --value 1\n)`,
          `sim:fork --using ethereumjs (\n  send ${BOB} --value 1\n)`,
        ].join("\n"),
      );
      expect(result.forks).toHaveLength(2);
      expect(result.chains).toEqual({});
      // One per fork: the scope around them asked the node for no block.
      expect(
        gnosis.asked.filter((m) => m.method === "eth_getBlockByNumber"),
      ).toHaveLength(2);
    });

    it("refuses another backend once the fork would lose changes", async () => {
      const other = using === "revm" ? "ethereumjs" : "revm";
      const result = await tag
        .script(
          `load sim\nsend ${ALICE} --value 1\nsim:fork --using ${other} (\n  print inside\n)`,
        )
        .simulate({ using });
      expect(result.success).toBe(false);
      expect(result.error).toContain(using);
      expect(result.error).toContain("inherit");
      expect(result.logs.join("\n")).not.toContain("inside");
    });

    it("puts the parent back after a fork that fails or stops early", async () => {
      const result = await tag
        .script(
          [
            "load sim",
            `send ${ALICE} --value 1`,
            `sim:fork --as ${BOB} (`,
            "  switch mainnet",
            `  send ${CAROL} --value 1`,
            `  sim:expect false`,
            ")",
          ].join("\n"),
        )
        .simulate({ using });
      expect(result.success).toBe(false);
      expect(to(result.actions)).toEqual([ALICE]);
      expect(to(result.forks[0].actions)).toEqual([CAROL]);
    });

    it("ends only the boxes of the fork that ended", async () => {
      const ended: string[] = [];
      await tag
        .with({
          onEntry: (entry) => {
            if (entry.title.startsWith("Simulate") && entry.state === "done")
              ended.push(entry.detail ?? "");
          },
        })
        .script(
          `load sim\nsend ${ALICE} --value 1\nsim:fork (\n  send ${BOB} --value 1\n)\nsend ${CAROL} --value 1`,
        )
        .simulate({ using });
      expect(ended).toHaveLength(2);
      for (const detail of ended)
        expect(detail).toContain("All transactions succeeded");
    });

    it("names the line the script has", async () => {
      const result = await tag
        .script(`print 1\n\nprint $missing`)
        .simulate({ using });
      expect(result.error).toMatch(/\b3\b/);
    });
  });
}
