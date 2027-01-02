import "../setup";
import { afterAll, beforeAll, describe, it } from "bun:test";
import { createEvml } from "@evmcrispr/core";
import type { Action, TransactionAction } from "@evmcrispr/sdk";
import { failureDiagnostic } from "@evmcrispr/sdk/host";
import {
  expect,
  getPublicClient,
  getTransports,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { evml } from "@evmcrispr/test-utils/evml";
import { gnosis } from "viem/chains";

/**
 * What a script reads while its actions are only prepared: the state after
 * those before, which nothing has sent.
 */
/** `mark(uint256)` adds one to what `at()` returns. */
const COUNTER = "0x00000000000000000000000000000000000c0017";
const COUNTER_CODE = "0x36600410600f575f545f5260205ff35b5f546001015f5500";
/** `at()` is the time of the block. */
const CLOCK = "0x00000000000000000000000000000000000c10c4";
const CLOCK_CODE = "0x425f5260205ff3";
const REVERTER = "0x00000000000000000000000000000000000e1119";
const REVERTER_CODE = "0x5f5ffd";

const count = `exec ${COUNTER} "mark(uint256)" 1`;
const read = `@get(${COUNTER} "at()(uint256)")`;

const setCode = (address: string, code: string) =>
  getPublicClient().request({
    method: "anvil_setCode" as never,
    params: [address, code] as never,
  });

describe("Sim > what a prepared script reads", () => {
  beforeAll(async () => {
    await setCode(COUNTER, COUNTER_CODE);
    await setCode(CLOCK, CLOCK_CODE);
    await setCode(REVERTER, REVERTER_CODE);
  });
  afterAll(async () => {
    for (const address of [COUNTER, CLOCK, REVERTER])
      await setCode(address, "0x");
  });

  const config = {
    account: TEST_ACCOUNT_ADDRESS,
    chainId: gnosis.id,
    transports: getTransports(),
  } as const;
  const prepare = async (lines: string[]) => {
    const printed: string[] = [];
    const entries: string[] = [];
    const actions = await evml
      .with({
        ...config,
        onOutput: (text) => void printed.push(text),
        onEntry: (entry) => void entries.push(entry.title),
      })
      .script(lines.join("\n"))
      .interpret();
    return { actions, printed, entries };
  };
  const failing = async (lines: string[]) => {
    const error = await prepare(lines).then(
      () => undefined,
      (err) => err,
    );
    return { error, diagnostic: failureDiagnostic(error) };
  };
  const dataOf = (actions: Action[]) =>
    actions.map((a) => (a as TransactionAction).data);

  it("is what the actions before it leave, each of them run once", async () => {
    const { actions, printed, entries } = await prepare([
      `print ${read}`,
      count,
      count,
      `print ${read}`,
      `print ${read}`,
      count,
      `print ${read}`,
      `exec ${COUNTER} "mark(uint256)" ${read}`,
    ]);
    expect(printed).to.eql(["0", "2", "2", "3"]);
    // The actions are the ones the script makes, and no more.
    expect(actions).to.have.length(4);
    expect(new Set(dataOf(actions).slice(0, 3)).size).to.eq(1);
    expect(BigInt(`0x${dataOf(actions)[3]!.slice(10)}`)).to.eq(3n);
    expect(entries).to.eql([]);
    // Nothing left the run.
    const [fresh] = (await prepare([`print ${read}`])).printed;
    expect(fresh).to.eq("0");
  }, 60000);

  it("follows the lines of an if, a loop and a definition", async () => {
    const { printed, actions } = await prepare([
      `def twice "" (`,
      `  ${count}`,
      `  ${count}`,
      `)`,
      `if true (`,
      `  ${count}`,
      `  print ${read}`,
      `)`,
      `loop $i of [1 2] (`,
      `  ${count}`,
      `  print ${read}`,
      `)`,
      `twice`,
      `print ${read}`,
    ]);
    expect(printed).to.eql(["1", "2", "3", "5"]);
    expect(actions).to.have.length(5);
  }, 60000);

  it("is at the time a wait leaves", async () => {
    const at = `@get(${CLOCK} "at()(uint256)")`;
    const { printed } = await prepare([
      `print ${at}`,
      "wait 3600",
      `print ${at}`,
    ]);
    expect(BigInt(printed[1]) - BigInt(printed[0]) >= 3600n).to.eq(true);
  }, 60000);

  it("stops at the line that reads past a failure, and only there", async () => {
    const broken = `exec ${REVERTER} "fail()"`;
    expect((await prepare([broken, count])).actions).to.have.length(2);
    const { error, diagnostic } = await failing([
      count,
      broken,
      count,
      `print ${read}`,
    ]);
    expect(diagnostic?.reason).to.eq("failed-action");
    expect(diagnostic?.action?.line).to.eq(2);
    expect(diagnostic?.read?.line).to.eq(4);
    expect(error.message).to.include("Line 4 reads the state after line 2");
  }, 60000);

  it("starts a fork only when something reads past an action", async () => {
    let loads = 0;
    const load = evml.registry.get("sim")!;
    const host = createEvml(config).use({
      name: "sim",
      load: () => {
        loads++;
        return load();
      },
    });
    const without = createEvml(config);
    const quiet = [`print ${read}`, count, count].join("\n");
    const reads = [count, `print ${read}`].join("\n");
    expect(await host.script(quiet).interpret()).to.have.length(2);
    expect(await without.script(quiet).interpret()).to.have.length(2);
    expect(loads).to.eq(0);
    await host.script(reads).interpret();
    expect(loads > 0).to.eq(true);
    const error = await without
      .script(reads)
      .interpret()
      .then(
        () => undefined,
        (err) => err,
      );
    expect(failureDiagnostic(error)?.reason).to.eq("missing-backend");
    expect(error.message).to.include("has not registered the sim module");
  }, 60000);

  it("is of the chain it was done on", async () => {
    const { printed } = await prepare([
      count,
      "switch sepolia",
      "set [$there] @block()",
      "switch gnosis",
      `print ${read}`,
      "print @bool($there > 0)",
    ]);
    expect(printed).to.eql(["1", "true"]);
  }, 60000);

  it("does not guess how an account would send a batch", async () => {
    const batch = ["batch (", `  ${count}`, `  ${count}`, ")"];
    expect((await prepare(batch)).actions).to.have.length(1);
    const { diagnostic } = await failing([...batch, `print ${read}`]);
    expect(diagnostic?.reason).to.eq("unknown-route");
    expect(diagnostic?.action?.line).to.eq(1);
  }, 60000);

  it("is where a fork in the script starts", async () => {
    const { printed, actions } = await prepare([
      "load sim",
      count,
      "sim:fork (",
      `  print ${read}`,
      `  ${count}`,
      `  print ${read}`,
      ")",
      `print ${read}`,
    ]);
    expect(printed).to.eql(["1", "2", "1"]);
    expect(actions).to.have.length(1);
    const pinned = await failing([
      "load sim",
      count,
      "sim:fork --block-number 1 (",
      `  print ${read}`,
      ")",
    ]);
    expect(pinned.error.message).to.include("has to inherit");
  }, 60000);
});
