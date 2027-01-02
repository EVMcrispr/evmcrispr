import "../setup";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { stageTiming } from "@evmcrispr/sdk";
import {
  evml,
  pairLogs,
  progressOf,
  type Reads,
  receiptFixture,
  runBoxes,
} from "@evmcrispr/test-utils/evml";
import { GNO, SOME_ADDRESS } from "../fixtures";

const GOVERNOR = "0x2222222222222222222222222222222222222222";
const TIMELOCK = "0x3333333333333333333333333333333333333333";
const now = () => Math.floor(Date.now() / 1000);
const block = `(
  exec ${GNO} transfer(address,uint256) ${SOME_ADDRESS} 100e18
)`;
const PROPOSE = `load governor
governor:propose ${GOVERNOR} "# Raise the grants budget
More words" ${block}`;

/** Answers with each value in turn, and then with the last one. */
const inTurn = (...values: unknown[]) => {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
};
const E18 = 10n ** 18n;

const governor = (reads: Reads): Reads => ({
  "timelock() view returns (address)": TIMELOCK,
  "getProposalId(address[],uint256[],bytes[],bytes32) view returns (uint256)":
    42n,
  "CLOCK_MODE() view returns (string)": "mode=timestamp",
  "COUNTING_MODE() view returns (string)": "support=bravo&quorum=for,abstain",
  "token() view returns (address)": GNO,
  "decimals() view returns (uint8)": 18,
  "quorum(uint256) view returns (uint256)": 1_000_000n * E18,
  "proposalVotes(uint256) view returns (uint256,uint256,uint256)": [
    310_000n * E18,
    1_200_000n * E18,
    0n,
  ],
  "proposalSnapshot(uint256) view returns (uint256)": () => BigInt(now() + 20),
  "proposalDeadline(uint256) view returns (uint256)": () => BigInt(now() + 40),
  ...reads,
});

describe("Governor > boxes", () => {
  const timing = { ...stageTiming };
  beforeAll(() => {
    evml.use(receiptFixture);
    stageTiming.every = 5;
  });
  afterAll(() => {
    Object.assign(stageTiming, timing);
  });

  for (const command of [
    `execute ${GOVERNOR} "Test"`,
    `timelock-execute ${TIMELOCK}`,
  ]) {
    it(`keeps both inner receipt checks in ${command}`, async () => {
      const script = `load governor
load checked
governor:${command} (
  checked:pair
)`;
      const run = (failed?: bigint) =>
        runBoxes(script, { logs: pairLogs(failed), reads: governor({}) });
      await run();
      await expect(run(1n)).rejects.toThrow("ExecutionFailure");
      await expect(run(2n)).rejects.toThrow("ExecutionFailure");
    });
  }

  it("follows a proposal from its creation until it can be queued", async () => {
    const { last, details, entries } = await runBoxes(PROPOSE, {
      reads: governor({
        "state(uint256) view returns (uint8)": inTurn(0, 1, 4),
      }),
    });
    expect(last.title).toBe("Proposal: Raise the grants budget");
    expect(details).toContain("Proposed");
    expect(details).toContain("For 1.2M, against 310K, quorum reached");
    expect(last).toMatchObject({
      state: "done",
      detail: "Succeeded. Run `governor:queue` next",
    });
    expect(progressOf(last)).toEqual([3, 5]);
    const labels = entries.map((s) => s.eta?.label);
    expect(labels).toContain("Voting starts in");
    expect(labels).toContain("Voting ends in");
  });

  it("ends with the date of a vote that opens in days", async () => {
    const { last } = await runBoxes(PROPOSE, {
      reads: governor({
        "state(uint256) view returns (uint8)": 0,
        "proposalSnapshot(uint256) view returns (uint256)": 2_000_000_000n,
      }),
    });
    expect(last.state).toBe("done");
    expect(last.detail).toBe("Proposed. Voting opens 18 May 2033, 03:33 UTC");
  });

  it("works out the date of a governor that counts in blocks", async () => {
    const { last } = await runBoxes(PROPOSE, {
      block: { number: 50_000_000n },
      reads: governor({
        "state(uint256) view returns (uint8)": 0,
        "CLOCK_MODE() view returns (string)": undefined,
        "clock() view returns (uint48)": undefined,
        // Twelve seconds each: ten days.
        "proposalSnapshot(uint256) view returns (uint256)": 50_072_000n,
      }),
    });
    expect(last.detail).toContain("Proposed. Voting opens around ");
    const said = Date.parse(last.detail!.split("around ")[1]) / 1000;
    expect(Math.abs(said - now() - 864_000)).toBeLessThan(120);
  });

  it("says why a proposal was defeated, once it is sure", async () => {
    const { last } = await runBoxes(PROPOSE, {
      reads: governor({
        "state(uint256) view returns (uint8)": 3,
        "quorum(uint256) view returns (uint256)": 5_000_000n * E18,
      }),
    });
    expect(last).toMatchObject({
      state: "failed",
      detail: "Defeated: quorum not reached",
    });
  });

  it("goes straight to its execution without a timelock", async () => {
    const { last } = await runBoxes(PROPOSE, {
      reads: governor({
        "timelock() view returns (address)": undefined,
        "state(uint256) view returns (uint8)": 4,
      }),
    });
    expect(last).toMatchObject({
      detail: "Succeeded. Run `governor:execute` next",
    });
    expect(progressOf(last)).toEqual([3, 3]);
  });

  it("ends when the contract does not say where the proposal stands", async () => {
    const { last } = await runBoxes(PROPOSE, {
      reads: governor({ "state(uint256) view returns (uint8)": undefined }),
    });
    expect(last).toMatchObject({
      state: "done",
      detail: "Proposed. The governor does not say where it stands",
    });
  }, 60_000);

  it("waits for a queued proposal, past a node that is behind", async () => {
    let at = 0;
    const { last, details } = await runBoxes(
      `load governor\ngovernor:queue ${GOVERNOR} "Raise it" ${block}`,
      {
        reads: governor({
          "state(uint256) view returns (uint8)": inTurn(4, 5),
          "proposalEta(uint256) view returns (uint256)": () =>
            BigInt((at ||= now() + 1)),
        }),
      },
    );
    expect(details).not.toContain("Succeeded. Run `governor:queue` next");
    expect(last).toMatchObject({
      state: "done",
      detail: "Ready. Run `governor:execute` next",
    });
    expect(progressOf(last)).toEqual([2, 2]);
  });

  const SCHEDULE = `load governor\ngovernor:timelock-schedule ${TIMELOCK} 2d ${block}`;

  it("ends a long delay with its date", async () => {
    const { last } = await runBoxes(SCHEDULE, {
      reads: {
        "getTimestamp(bytes32) view returns (uint256)": inTurn(
          0n,
          2_000_000_000n,
        ),
      },
    });
    expect(last).toMatchObject({
      title: `Schedule a call on timelock ${TIMELOCK}`,
      state: "done",
      detail: "Scheduled. Executable from 18 May 2033, 03:33 UTC",
    });
    expect(progressOf(last)).toEqual([1, 2]);
  });

  it("says when an operation was cancelled", async () => {
    const { last } = await runBoxes(SCHEDULE, {
      reads: {
        "getTimestamp(bytes32) view returns (uint256)": inTurn(
          BigInt(now() + 30),
          0n,
        ),
      },
    });
    expect(last).toMatchObject({
      state: "stopped",
      detail: "Cancelled on-chain",
    });
  });

  it("does not follow what a proposal only holds", async () => {
    const { entries } = await runBoxes(
      `load governor
governor:propose ${GOVERNOR} "Schedule it" (
  governor:timelock-schedule ${TIMELOCK} 2d ${block}
)`,
      { reads: governor({ "state(uint256) view returns (uint8)": 7 }) },
    );
    expect(new Set(entries.map((s) => s.title))).toEqual(
      new Set(["Proposal: Schedule it"]),
    );
  });

  it("keeps reading the chain of the proposal after a switch", async () => {
    const { last } = await runBoxes(`${PROPOSE}\nswitch mainnet`, {
      reads: governor({ "state(uint256) view returns (uint8)": 7 }),
    });
    expect(last).toMatchObject({ state: "done", detail: "Executed" });
  });

  it("names the token of the votes, also in a batch, and lists its address", async () => {
    const line = `governor:delegate ${GNO} to ${SOME_ADDRESS}`;
    for (const script of [line, `batch (\n  ${line}\n)`]) {
      const { last } = await runBoxes(`load governor\n${script}`, {
        reads: { "symbol() view returns (string)": "UNI" },
      });
      expect(last).toMatchObject({
        title: `Delegate the votes of UNI to ${SOME_ADDRESS}`,
        fields: [["token", GNO]],
      });
    }
    const { last } = await runBoxes(`load governor\n${line}`, {
      reads: { "symbol() view returns (string)": undefined },
    });
    expect(last.title).toBe(`Delegate the votes of ${GNO} to ${SOME_ADDRESS}`);
  });
});
