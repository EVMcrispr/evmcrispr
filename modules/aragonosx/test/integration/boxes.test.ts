import "../setup";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { stageTiming } from "@evmcrispr/sdk";
import { TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import {
  evml,
  pairLogs,
  progressOf,
  receiptFixture,
  runBoxes,
} from "@evmcrispr/test-utils/evml";
import { type Address, type Hex, toEventSelector, toHex } from "viem";
import {
  DAO_ADDRESS,
  MULTISIG_PLUGIN,
  PREAMBLE,
  TOKEN_VOTING_PLUGIN,
} from "../fixtures";

const now = () => Math.floor(Date.now() / 1000);
const word = (value: bigint) => toHex(value, { size: 32 });
const created = (address: Address): { address: Address; topics: Hex[] } => ({
  address,
  topics: [
    toEventSelector(
      "ProposalCreated(uint256,address,uint64,uint64,bytes,(address,uint256,bytes)[],uint256)",
    ),
    word(7n),
    word(BigInt(TEST_ACCOUNT_ADDRESS)),
  ],
});
const propose = (plugin: string, options: string) => `${PREAMBLE}
aragonosx:connect ${DAO_ADDRESS} (
  aragonosx:propose ${plugin} ${options} (
    aragonosx:grant EXECUTE on dao to ${TEST_ACCOUNT_ADDRESS}
  )
)`;

const VOTE =
  "getProposal(uint256) view returns (bool open, bool executed, (uint8 votingMode, uint32 supportThreshold, uint64 startDate, uint64 endDate, uint256 snapshotBlock, uint256 minVotingPower) parameters, (uint256 abstain, uint256 yes, uint256 no) tally)";
const MULTISIG =
  "getProposal(uint256) view returns (bool executed, uint16 approvals, (uint16 minApprovals, uint64 snapshotBlock, uint64 startDate, uint64 endDate) parameters)";
const CAN_EXECUTE = "canExecute(uint256) view returns (bool)";

const vote = (open: boolean, ends: number, yes: bigint, no: bigint) => [
  open,
  false,
  {
    votingMode: 0,
    supportThreshold: 500_000,
    startDate: BigInt(now() - 100),
    endDate: BigInt(ends),
    snapshotBlock: 1n,
    minVotingPower: 100n,
  },
  { abstain: 0n, yes, no },
];
const multisig = (approvals: number) => [
  false,
  approvals,
  {
    minApprovals: 3,
    snapshotBlock: 1n,
    startDate: BigInt(now() - 100),
    endDate: BigInt(now() + 864_000),
  },
];

describe("Aragonosx > boxes", () => {
  const timing = { ...stageTiming };
  beforeAll(() => {
    evml.use(receiptFixture);
    stageTiming.every = 5;
  });
  afterAll(() => {
    Object.assign(stageTiming, timing);
  });

  for (const command of ["act", "propose admin"]) {
    it(`keeps both inner receipt checks in ${command}`, async () => {
      const script = `${PREAMBLE}
load checked
aragonosx:connect ${DAO_ADDRESS} (
  aragonosx:${command} (
    checked:pair
  )
)`;
      const run = (failed?: bigint) =>
        runBoxes(script, { logs: pairLogs(failed) });
      await run();
      await expect(run(1n)).rejects.toThrow("ExecutionFailure");
      await expect(run(2n)).rejects.toThrow("ExecutionFailure");
      const optional = script.replace(
        `${command} (`,
        `${command} --allow-failure-map 1 (`,
      );
      await runBoxes(optional, { logs: pairLogs(1n) });
      await expect(runBoxes(optional, { logs: pairLogs(2n) })).rejects.toThrow(
        "ExecutionFailure",
      );
    });
  }

  it("fills a bar with the support of a token vote until it passes", async () => {
    let reads = 0;
    const { last, details, entries } = await runBoxes(
      propose("token-voting", '--metadata "Budget: raise it"'),
      {
        logs: [created(TOKEN_VOTING_PLUGIN)],
        reads: {
          [VOTE]: () =>
            reads++
              ? vote(false, now() - 1, 58n, 42n)
              : vote(true, now() + 30, 31n, 69n),
          [CAN_EXECUTE]: () => reads > 1,
        },
      },
    );
    expect(last.title).toBe("Proposal: Budget: raise it");
    expect(details).toContain("31% of the 50% support needed");
    expect(entries.some((s) => s.amount?.done === 62)).toBe(true);
    expect(last).toMatchObject({
      state: "done",
      detail: "Passed with 58% support. Run `aragonosx:execute-proposal` next",
    });
  });

  it("does not reject a vote the chain still holds open", async () => {
    let reads = 0;
    const { last, details } = await runBoxes(propose("token-voting", ""), {
      logs: [created(TOKEN_VOTING_PLUGIN)],
      reads: {
        [VOTE]: () => vote(++reads < 6, now() - 1, 31n, 69n),
        [CAN_EXECUTE]: false,
      },
    });
    expect(reads).toBeGreaterThan(6);
    expect(details).toContain("31% of the 50% support needed");
    expect(last).toMatchObject({
      state: "failed",
      detail: "Rejected with 31% support",
    });
  });

  it("has a segment per approval a multisig needs", async () => {
    let approvals = 0;
    const { last, details } = await runBoxes(
      propose("multisig", "--approve true"),
      {
        logs: [created(MULTISIG_PLUGIN)],
        reads: {
          [MULTISIG]: () => multisig(Math.min(++approvals, 3)),
        },
      },
    );
    expect(last.title).toBe("Propose an action on multisig");
    expect(details).toContain("2 of 3 approvals");
    expect(last).toMatchObject({
      state: "done",
      detail: "3 of 3 approvals. Run `aragonosx:execute-proposal` next",
    });
    expect(progressOf(last)).toEqual([3, 3]);
    // Up to a few, the console draws each as a segment.
    expect(last.amount).toEqual({ done: 3, total: 3 });
  });

  it("ends at once when the receipt names no proposal", async () => {
    const { last } = await runBoxes(propose("multisig", ""));
    expect(last).toMatchObject({ state: "done", detail: "Proposed" });
  });
});
