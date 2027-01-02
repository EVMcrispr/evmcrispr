import "../setup";
import { beforeAll, describe, expect, it } from "bun:test";
import type { SmartBatchAction } from "@evmcrispr/sdk/host";
import {
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { type Address, encodeDeployData, parseAbi } from "viem";
import { withNexus } from "../../../../packages/test-utils/src/onchain/smart-account";
import { COUNTING_VAULT_BYTECODE } from "../fixtures/counting-vault";

const KINDS = {
  /** Replaces any allowance. */
  plain: [false, false],
  /** Replaces one only from or to zero. */
  strict: [true, false],
  /** Has `increaseAllowance`. */
  increasing: [false, true],
} as const;
type Kind = keyof typeof KINDS;

/** What a command approves by itself, in an ordinary and in a smart batch. */
describe("Vault > approvals of a batch", () => {
  const client = getPublicClient();
  const wallet = getWalletClients()[0];
  const vaults = {} as Record<Kind, Address>;

  beforeAll(async () => {
    for (const kind of Object.keys(KINDS) as Kind[]) {
      const hash = await wallet.sendTransaction({
        account: wallet.account!,
        chain: wallet.chain,
        data: encodeDeployData({
          abi: parseAbi(["constructor(bool, bool)"]),
          bytecode: COUNTING_VAULT_BYTECODE,
          args: KINDS[kind],
        }),
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      vaults[kind] = receipt.contractAddress!;
    }
  });

  /** What `lines` did over an allowance of `start`: how often it was
   *  increased, approved and reset, and what they left of it. */
  async function counted(
    start: number,
    lines: string,
    { kind = "plain" as Kind, smart = true } = {},
  ): Promise<number[]> {
    const printed: string[] = [];
    // An account with code of its own sends no ordinary batch.
    const withAccount: typeof withNexus = smart
      ? withNexus
      : (_client, _wallet, run) => run(`0x${"1234".padStart(40, "0")}`);
    const counters = ["increases", "approvals", "resets"];
    const count = (name: string) => `$v::{${name}()(uint256)}`;
    await withAccount(client, wallet, async (account) => {
      await new Interpreter(evml.registry, {
        account,
        chainId: client.chain!.id,
        transports: getTransports(),
        onOutput: (text) => printed.push(text),
      }).interpret(`load vault
load sim
set $v ${vaults[kind]}
sim:fork --using revm (
  sim:set-balance @me 100e18
  exec $v "approve(address,uint256)" $v ${start}
  set [${counters.map((name) => `$${name}`).join(" ")}] [${counters.map(count).join(" ")}]
  batch ${smart ? "!" : ""}(
    ${lines}
  )
  ${counters.map((name) => `print @num(${count(name)} - $${name})`).join("\n  ")}
  print $v::{allowance(address,address)(uint256) @me $v}
)`);
    });
    return printed.map(Number);
  }
  const ONCE = "vault:deposit 80 into $v";
  const TWICE = `${ONCE}\n    ${ONCE}`;

  for (const smart of [true, false])
    describe(smart ? "smart" : "ordinary", () => {
      it("adds what each spend takes, so the allowance ends as it was", async () => {
        for (const start of [0, 30, 100, 170])
          expect(await counted(start, TWICE, { smart })).toEqual([
            0,
            2,
            0,
            start,
          ]);
      }, 90000);
      it("increases it, when the token can", async () => {
        const kind = "increasing";
        for (const start of [0, 100])
          expect(await counted(start, TWICE, { smart, kind })).toEqual([
            2,
            0,
            0,
            start,
          ]);
      }, 60000);
      it("resets what there is, when the token needs it", async () => {
        const kind = "strict";
        expect(await counted(30, TWICE, { smart, kind })).toEqual([
          0, 2, 2, 30,
        ]);
        expect(await counted(0, TWICE, { smart, kind })).toEqual([0, 2, 0, 0]);
      }, 60000);
      it("replaces it with --allowance exact", async () => {
        const line = `${ONCE} --allowance exact`;
        for (const kind of ["plain", "increasing"] as const)
          expect(await counted(100, line, { smart, kind })).toEqual([
            0, 1, 0, 0,
          ]);
        expect(await counted(30, line, { smart, kind: "strict" })).toEqual([
          0, 1, 1, 0,
        ]);
      }, 60000);
      it("leaves it alone with --allowance keep", async () => {
        expect(
          await counted(100, `${ONCE} --allowance keep`, { smart }),
        ).toEqual([0, 0, 0, 20]);
      }, 60000);
      it("makes it the amount that is written, also for the next line", async () => {
        const line = `${ONCE} --allowance 200\n    ${ONCE} --allowance keep`;
        expect(await counted(30, line, { smart })).toEqual([0, 1, 0, 40]);
        expect(await counted(30, line, { smart, kind: "strict" })).toEqual([
          0, 1, 1, 40,
        ]);
      }, 60000);
      it("makes it unlimited, once", async () => {
        const line = `${ONCE} --allowance unlimited\n    ${ONCE} --allowance unlimited`;
        expect((await counted(30, line, { smart })).slice(0, 3)).toEqual([
          0, 1, 0,
        ]);
        expect(
          (await counted(30, line, { smart, kind: "strict" })).slice(0, 3),
        ).toEqual([0, 1, 1]);
      }, 60000);
      it("leaves an unlimited one", async () => {
        const line = `exec $v "approve(address,uint256)" $v ${2n ** 256n - 1n}\n    ${ONCE}`;
        // The line of the script is the only approval.
        for (const kind of Object.keys(KINDS) as Kind[])
          expect((await counted(0, line, { smart, kind })).slice(0, 3)).toEqual(
            [0, 1, 0],
          );
      }, 90000);
    });

  it("adds an amount that is read when the batch runs", async () => {
    const line =
      "set $n! $v::!{convertToShares(uint256)(uint256) 80}\n    vault:deposit $n! into $v\n    vault:deposit $n! into $v";
    expect(await counted(100, line)).toEqual([0, 2, 0, 100]);
    expect(await counted(100, line, { kind: "strict" })).toEqual([
      0, 2, 2, 100,
    ]);
    expect(await counted(100, line, { kind: "increasing" })).toEqual([
      2, 0, 0, 100,
    ]);
  }, 60000);

  it("takes an allowance that is read when the batch runs", async () => {
    const line =
      "set $n! $v::!{convertToShares(uint256)(uint256) 200}\n    vault:deposit 80 into $v --allowance $n!";
    expect(await counted(30, line)).toEqual([0, 1, 0, 120]);
    await expect(counted(30, line.replace("200", "79"))).rejects.toThrow();
  }, 60000);

  it("sees an allowance that changes inside the batch", async () => {
    const line = `exec $v "approve(address,uint256)" $v 10\n    ${ONCE}`;
    expect(await counted(170, line)).toEqual([0, 2, 0, 10]);
  }, 60000);

  it("joins the condition of the branch it is in", async () => {
    const line = (is: number) =>
      `if @bool!($v::!{convertToShares(uint256)(uint256) 1} == ${is}) (\n      ${ONCE}\n    )`;
    expect(await counted(10, line(1))).toEqual([0, 1, 0, 10]);
    expect(await counted(10, line(2))).toEqual([0, 0, 0, 10]);
    expect(await counted(10, line(1), { kind: "strict" })).toEqual([
      0, 1, 1, 10,
    ]);
    expect(await counted(10, line(2), { kind: "strict" })).toEqual([
      0, 0, 0, 10,
    ]);
  }, 60000);

  it("says in the plan when each approval runs", async () => {
    await withNexus(client, wallet, async (account) => {
      const interpreter = new Interpreter(evml.registry, {
        account,
        chainId: client.chain!.id,
        transports: getTransports(),
      });
      const [batch] = await interpreter.interpret(
        `load vault\nbatch !(\n  vault:deposit 80 into ${vaults.strict}\n)`,
      );
      expect(
        (batch as SmartBatchAction).plan.steps.map((step) =>
          step.kind === "composable" ? step.onlyIf : step.kind,
        ),
      ).toEqual([
        // Keeps the allowance there is, which the reset clears.
        undefined,
        "if the allowance is not unlimited",
        "if the allowance is not unlimited",
        undefined,
      ]);
    });
  }, 60000);

  it("says both conditions of an approval in a branch", async () => {
    await withNexus(client, wallet, async (account) => {
      const [batch] = await new Interpreter(evml.registry, {
        account,
        chainId: client.chain!.id,
        transports: getTransports(),
      }).interpret(
        `load vault\nset $v ${vaults.plain}\nbatch !(\n  if @bool!($v::!{approvals()(uint256)} == 1) (\n    vault:deposit 80 into $v\n  )\n)`,
      );
      const says = (batch as SmartBatchAction).plan.steps.flatMap((step) =>
        step.kind === "composable" && step.onlyIf ? [step.onlyIf] : [],
      );
      expect(says).toEqual([
        "if its condition holds and the allowance is not unlimited",
      ]);
    });
  }, 60000);
});
