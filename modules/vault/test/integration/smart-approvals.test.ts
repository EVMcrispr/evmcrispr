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

/** A smart batch approves only what its spend lacks when it runs. */
describe("Vault > approvals of a smart batch", () => {
  const client = getPublicClient();
  const wallet = getWalletClients()[0];
  const vaults: Record<string, Address> = {};

  beforeAll(async () => {
    for (const strict of [false, true]) {
      const hash = await wallet.sendTransaction({
        account: wallet.account!,
        chain: wallet.chain,
        data: encodeDeployData({
          abi: parseAbi(["constructor(bool)"]),
          bytecode: COUNTING_VAULT_BYTECODE,
          args: [strict],
        }),
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      vaults[String(strict)] = receipt.contractAddress!;
    }
  });

  /** The approvals and resets that `lines` made over an allowance of
   *  `start`, and the allowance they left. */
  async function counted(
    start: number,
    lines: string,
    { strict = false, smart = true } = {},
  ): Promise<number[]> {
    const printed: string[] = [];
    // An account with code of its own sends no ordinary batch.
    const withAccount: typeof withNexus = smart
      ? withNexus
      : (_client, _wallet, run) => run(`0x${"1234".padStart(40, "0")}`);
    await withAccount(client, wallet, async (account) => {
      await new Interpreter(evml.registry, {
        account,
        chainId: client.chain!.id,
        transports: getTransports(),
        onOutput: (text) => printed.push(text),
      }).interpret(`load vault
load sim
set $v ${vaults[String(strict)]}
sim:fork --using revm (
  sim:set-balance @me 100e18
  exec $v "approve(address,uint256)" $v ${start}
  set [$approvals $resets] [$v::{approvals()(uint256)} $v::{resets()(uint256)}]
  batch ${smart ? "!" : ""}(
    ${lines}
  )
  print @num($v::{approvals()(uint256)} - $approvals)
  print @num($v::{resets()(uint256)} - $resets)
  print $v::{allowance(address,address)(uint256) @me $v}
)`);
    });
    return printed.map(Number);
  }
  const TWICE = "vault:deposit 80 into $v\n    vault:deposit 80 into $v";

  for (const smart of [true, false])
    describe(smart ? "smart" : "ordinary", () => {
      it("approves the second spend only, when the first is covered", async () => {
        expect(await counted(100, TWICE, { smart })).toEqual([1, 0, 0]);
      }, 60000);
      it("approves nothing when both are covered", async () => {
        expect(await counted(170, TWICE, { smart })).toEqual([0, 0, 10]);
      }, 60000);
      it("resets what is left, when the token needs it", async () => {
        const strict = true;
        expect(await counted(100, TWICE, { smart, strict })).toEqual([1, 1, 0]);
        expect(await counted(80, TWICE, { smart, strict })).toEqual([1, 0, 0]);
      }, 60000);
      it("leaves it alone with --no-approve", async () => {
        const line = "vault:deposit 80 into $v --no-approve true";
        expect(await counted(100, line, { smart })).toEqual([0, 0, 20]);
      }, 60000);
    });

  it("compares an amount that is read when the batch runs", async () => {
    const line =
      "set $n! $v::!{convertToShares(uint256)(uint256) 80}\n    vault:deposit $n! into $v\n    vault:deposit $n! into $v";
    expect(await counted(170, line)).toEqual([0, 0, 10]);
    expect(await counted(100, line, { strict: true })).toEqual([1, 1, 0]);
  }, 60000);

  it("sees an allowance that changes inside the batch", async () => {
    const line =
      'exec $v "approve(address,uint256)" $v 10\n    vault:deposit 80 into $v';
    expect(await counted(170, line)).toEqual([2, 0, 0]);
  }, 60000);

  it("joins the condition of the branch it is in", async () => {
    const line = (is: number) =>
      `if @bool!($v::!{convertToShares(uint256)(uint256) 1} == ${is}) (\n      vault:deposit 80 into $v\n    )`;
    expect(await counted(10, line(1))).toEqual([1, 0, 0]);
    expect(await counted(10, line(2))).toEqual([0, 0, 10]);
    expect(await counted(90, line(1))).toEqual([0, 0, 10]);
  }, 60000);

  it("says in the plan when each approval runs", async () => {
    await withNexus(client, wallet, async (account) => {
      const interpreter = new Interpreter(evml.registry, {
        account,
        chainId: client.chain!.id,
        transports: getTransports(),
      });
      const [batch] = await interpreter.interpret(
        `load vault\nbatch !(\n  vault:deposit 80 into ${vaults.true}\n)`,
      );
      expect(
        (batch as SmartBatchAction).plan.steps.map((step) =>
          step.kind === "composable" ? step.onlyIf : step.kind,
        ),
      ).toEqual([
        "if the allowance is too low",
        "if the allowance is too low",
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
        `load vault\nset $v ${vaults.false}\nbatch !(\n  if @bool!($v::!{approvals()(uint256)} == 1) (\n    vault:deposit 80 into $v\n  )\n)`,
      );
      const says = (batch as SmartBatchAction).plan.steps.flatMap((step) =>
        step.kind === "composable" && step.onlyIf ? [step.onlyIf] : [],
      );
      expect(says).toEqual([
        "if its condition holds and the allowance is too low",
      ]);
    });
  }, 60000);
});
