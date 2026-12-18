import "../setup";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { stageTiming } from "@evmcrispr/sdk";
import { runBoxes } from "@evmcrispr/test-utils/evml";
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  toEventSelector,
  toHex,
} from "viem";
import { DAO, DAO3, FEE_AMOUNT, FEE_FORWARDER } from "../fixtures";

const VOTING = DAO["disputable-voting.open"] as Address;
const now = () => Math.floor(Date.now() / 1000);
const E18 = 10n ** 18n;
const FORWARD = `load aragonos
aragonos:connect ${DAO.kernel} (
  aragonos:forward ${VOTING} (
    exec ${DAO.acl} "poke()"
  ) --context "Raise the grants budget"
)`;
const started = (signature: string) => [
  {
    address: VOTING,
    topics: [
      toEventSelector(signature),
      toHex(42n, { size: 32 }),
      toHex(1n, { size: 32 }),
    ],
  },
];
const VOTE =
  "getVote(uint256) view returns (bool open, bool executed, uint64 startDate, uint64 snapshotBlock, uint64 supportRequired, uint64 minAcceptQuorum, uint256 yea, uint256 nay, uint256 votingPower)";

describe("AragonOS > boxes", () => {
  const timing = { ...stageTiming };
  beforeAll(() => {
    stageTiming.every = 5;
  });
  afterAll(() => {
    Object.assign(stageTiming, timing);
  });

  it("follows the vote a forwarding starts", async () => {
    let reads = 0;
    const { last, details } = await runBoxes(FORWARD, {
      logs: started("StartVote(uint256,address,string)"),
      reads: {
        [VOTE]: () => [
          ++reads < 3,
          false,
          BigInt(now() - (reads < 3 ? 70 : 101)),
          1n,
          E18 / 2n,
          E18 / 20n,
          31n,
          69n,
          100n,
        ],
        "voteTime() view returns (uint64)": 100n,
        "canExecute(uint256) view returns (bool)": false,
      },
    });
    expect(last.title).toBe("Forward: Raise the grants budget");
    expect(details).toContain("Vote 42: 31% of the 50% support needed");
    expect(last).toMatchObject({
      state: "failed",
      detail: "Vote 42 was rejected with 31% support",
    });
  });

  it("only names a disputable vote", async () => {
    const { last } = await runBoxes(FORWARD, {
      logs: started("StartVote(uint256,address,bytes,bytes)"),
    });
    expect(last).toMatchObject({ state: "done", detail: "Vote 42 started" });
  });

  it("approves the fee a smaller allowance does not cover", async () => {
    const { sent } = await runBoxes(
      FORWARD.replace(VOTING, DAO3[FEE_FORWARDER]),
      { reads: { "allowance(address,address) view returns (uint256)": 1n } },
    );
    const spender = DAO3[FEE_FORWARDER];
    const approve = (amount: bigint) =>
      encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [spender as Address, amount],
      });
    expect(sent.map((a) => ("data" in a ? a.data : undefined))).toEqual([
      approve(0n),
      approve(FEE_AMOUNT),
      expect.stringMatching(/^0x/),
    ]);
  });

  it("ends as confirmed when nothing was put to a vote", async () => {
    const { last } = await runBoxes(FORWARD);
    expect(last).toMatchObject({ state: "done", detail: "Confirmed" });
  });
});
