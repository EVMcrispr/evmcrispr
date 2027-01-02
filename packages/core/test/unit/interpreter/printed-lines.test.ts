import { describe, expect, it } from "bun:test";
import "../../setup.js";

import type { Action } from "@evmcrispr/sdk";
import { defineCommand, defineModule, RevertError } from "@evmcrispr/sdk";
import type { ActionReport } from "@evmcrispr/sdk/host";
import { custom } from "viem";
import { createEvml } from "../../../src/evml/tag";

const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
const TOKEN = "0x4f4F9b8D5B4d0Dc10506e5551B0513B61fD59e75";
const HASH = `0x${"ab".repeat(32)}` as const;
const SENT = `Sent [${HASH}](https://etherscan.io/tx/${HASH})`;
const EXEC = `exec ${TOKEN} "transfer(address,uint256)" ${ACCOUNT} 1`;
const CALL = `Call transfer on ${TOKEN}`;
const READ = `${TOKEN}::!{balanceOf(address)(uint256) ${ACCOUNT}}`;

const fakeTransport = custom({
  request: async ({ method, params }: { method: string; params?: any }) => {
    if (method === "eth_chainId") return "0x1";
    if (method === "eth_blockNumber") return "0x9";
    if (method === "eth_getTransactionReceipt")
      return {
        transactionHash: params[0],
        blockNumber: "0x9",
        blockHash: `0x${"cd".repeat(32)}`,
        transactionIndex: "0x0",
        from: ACCOUNT,
        to: ACCOUNT,
        cumulativeGasUsed: "0x1",
        gasUsed: "0x1",
        effectiveGasPrice: "0x1",
        contractAddress: null,
        logs: [],
        logsBloom: `0x${"00".repeat(256)}`,
        status: "0x1",
        type: "0x2",
      };
    throw new Error(`unexpected RPC call: ${method}`);
  },
});

// `stub:pair` approves and swaps, named as one command.
const pair = defineCommand({
  name: "pair",
  description: "two named actions",
  args: [],
  async run(_module, _args, { report }) {
    return report
      .task("Swap 100 USDC → WETH")
      .send(
        "approve 100 USDC",
        { to: ACCOUNT, data: "0x01" },
        { noun: "approval", leaves: "The allowance stays" },
      )
      .send("swap", { to: ACCOUNT, data: "0x02" }, { noun: "swap" });
  },
});
const Stub = defineModule({
  name: "stub",
  commands: {
    pair: { load: async () => ({ default: pair }), description: "pair" },
  },
});
const evml = createEvml({ account: ACCOUNT, transports: { 1: fakeTransport } });
evml.use(Stub);

const confirmed = async (_action: Action, report?: ActionReport) => {
  report?.sent(HASH);
  return { status: "success", blockNumber: 7n };
};

/** What a host that only prints gets from a run. */
async function printed(
  script: string,
  onAction: (action: Action, report?: ActionReport) => Promise<unknown>,
) {
  const lines: string[] = [];
  await evml
    .with({ onLog: (line) => lines.push(line) })
    .script(script)
    .interpret({ onAction })
    .catch(() => {});
  return lines;
}

describe("the lines of a run", () => {
  it("one transfer", async () => {
    expect(await printed(EXEC, confirmed)).toEqual([
      `${CALL}: Waiting for wallet…`,
      `${CALL}: ${SENT}`,
      `${CALL}: Confirmed in block 7`,
    ]);
  });

  it("an approval and a swap", async () => {
    expect(await printed("load stub\nstub:pair", confirmed)).toEqual([
      "Swap 100 USDC → WETH: 1 of 2, approve 100 USDC: waiting for wallet…",
      `Swap 100 USDC → WETH: 1 of 2, approve 100 USDC: s${SENT.slice(1)}`,
      "Swap 100 USDC → WETH: 1 of 2, approve 100 USDC: confirmed in block 7",
      "Swap 100 USDC → WETH: 2 of 2, swap: waiting for wallet…",
      `Swap 100 USDC → WETH: 2 of 2, swap: s${SENT.slice(1)}`,
      "Swap 100 USDC → WETH: Confirmed in block 7",
    ]);
  });

  it("a batch", async () => {
    expect(
      await printed(`batch (\n  ${EXEC}\n  ${EXEC}\n)`, confirmed),
    ).toEqual([
      `Batch of 2 calls on Ethereum: Waiting for wallet…\n\n${CALL} and ${CALL}`,
      `Batch of 2 calls on Ethereum: ${SENT}\n\n${CALL} and ${CALL}`,
      `Batch of 2 calls on Ethereum: Confirmed in block 7\n\n${CALL} and ${CALL}`,
    ]);
  });

  it("a revert", async () => {
    expect(
      await printed(EXEC, async (_action, report) => {
        report?.sent(HASH);
        throw new RevertError("Transaction reverted on-chain");
      }),
    ).toEqual([
      `${CALL}: Waiting for wallet…`,
      `${CALL}: ${SENT}`,
      `${CALL}: Reverted`,
    ]);
  });

  it("three assertions", async () => {
    const check = `assert [${READ} >= 5]`;
    expect(
      await printed([check, check, check].join("\n"), async () => "0x"),
    ).toEqual([
      "Assertions: Checking",
      `✓ ${READ} >= 5`,
      `✓ ${READ} >= 5`,
      `✓ ${READ} >= 5`,
      "Assertions: 3 passed",
    ]);
  });

  it("groups a local list comparison with the live checks beside it", async () => {
    const list = "[1 [2 3]] == [1 [2 3]]";
    expect(
      await printed(
        `assert [${list}]\nassert [${READ} >= 5]`,
        async () => "0x",
      ),
    ).toEqual([
      "Assertions: Checking",
      `✓ ${list}`,
      `✓ ${READ} >= 5`,
      "Assertions: 2 passed",
    ]);
  });

  it("a print", async () => {
    expect(await printed('print "one\\ntwo" 3', confirmed)).toEqual([
      "one\ntwo3",
    ]);
  });
});
