import "../../setup";
import { it } from "bun:test";
import {
  expect,
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import { describeCommand, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { decodeFunctionData, parseAbi, toFunctionSelector } from "viem";
import { withNexus } from "../../../../../packages/test-utils/src/onchain/smart-account";
import {
  CFA_FORWARDER,
  FLOW_SCHEDULER,
  RATE_1000_PER_MONTH,
  RECEIVER,
  SOME_ADDRESS,
  XDAIX,
} from "../../fixtures";

const schedulerAbi = parseAbi([
  "function createFlowSchedule(address superToken, address receiver, uint32 startDate, uint32 startMaxDelay, int96 flowRate, uint256 startAmount, uint32 endDate, bytes userData, bytes ctx)",
]);
const forwarderAbi = parseAbi([
  "function updateFlowOperatorPermissions(address token, address flowOperator, uint8 permissions, int96 flowrateAllowance) returns (bool)",
]);

// Fixed future timestamps (2033) — safely past the pinned fork block's time.
const START = 2000000000;
const END = START + 30 * 86400;

describeCommand("schedule-flow", {
  describeName:
    "Superfluid > commands > schedule-flow <rate> <token> to <receiver>",
  module: "superfluid",
  preamble: "load superfluid",
  cases: [
    {
      name: "can schedule an end-only flow on a fork",
      script: `load sim
sim:fork --using revm (
  sim:set-balance @me 100e18
  superfluid:schedule-flow 0 ${XDAIX} to ${RECEIVER} --end ${END}
)`,
      validate: () => {},
    },
    {
      name: "never grants extra create allowance for an end-only schedule",
      script: `superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --end ${END}`,
      validate: (actions) => {
        const { args } = decodeFunctionData({
          abi: forwarderAbi,
          data: (actions[0] as any).data,
        });
        expect(args?.[3]).to.eq(0n);
      },
    },
    {
      name: "grants create+delete to the scheduler and creates a start+end schedule",
      script: `superfluid:schedule-flow 1000e18/mo ${XDAIX} to ${RECEIVER} --start ${START} --end ${END}`,
      validate: (actions) => {
        expect(actions).to.have.length(2);
        const [grant, create] = actions as any[];

        const { args: grantArgs = [] } = decodeFunctionData({
          abi: forwarderAbi,
          data: grant.data,
        });
        expect((grantArgs[1] as string).toLowerCase()).to.eq(
          FLOW_SCHEDULER.toLowerCase(),
        );
        expect(grantArgs[2]).to.eq(5); // CREATE(1) | DELETE(4)
        expect(grantArgs[3]).to.eq(RATE_1000_PER_MONTH);

        expect((create.to as string).toLowerCase()).to.eq(
          FLOW_SCHEDULER.toLowerCase(),
        );
        const { args = [] } = decodeFunctionData({
          abi: schedulerAbi,
          data: create.data,
        });
        expect(args[2]).to.eq(START);
        expect(args[4]).to.eq(RATE_1000_PER_MONTH);
        expect(args[6]).to.eq(END);
      },
    },
    {
      name: "grants only delete for an end-only schedule with rate 0",
      script: `superfluid:schedule-flow 0 ${XDAIX} to ${RECEIVER} --end ${END}`,
      validate: (actions) => {
        expect(actions).to.have.length(2);
        const { args: grantArgs = [] } = decodeFunctionData({
          abi: forwarderAbi,
          data: (actions[0] as any).data,
        });
        expect(grantArgs[2]).to.eq(4); // DELETE only
      },
    },
    {
      name: "gives the keeper 3 days to start the stream, or --start-window",
      script: `superfluid:schedule-flow 1000e18/mo ${XDAIX} to ${RECEIVER} --start ${START} --allowance keep
superfluid:schedule-flow 1000e18/mo ${XDAIX} to ${RECEIVER} --start ${START} --start-window 1d --allowance keep`,
      validate: (actions) => {
        const windows = (actions as any[]).map(
          ({ data }) =>
            decodeFunctionData({ abi: schedulerAbi, data }).args?.[3],
        );
        expect(windows).to.eql([3 * 86400, 86400]);
      },
    },
    {
      name: "sets an allowance for every schedule that is still open",
      script: `batch (
  superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --start-amount 100e18 --allowance keep
  superfluid:schedule-flow 100 ${XDAIX} to ${SOME_ADDRESS} --start ${START} --start-amount 200e18 --allowance exact
  superfluid:unschedule-flow ${XDAIX} to ${RECEIVER}
  superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --start-amount 400e18 --allowance exact
)`,
      validate: (actions) => {
        const amounts = (actions[0] as any).actions
          .filter(({ data }: any) => data.startsWith("0x095ea7b3"))
          .map(({ data }: any) => BigInt(`0x${data.slice(74)}`) / 10n ** 18n);
        expect(amounts).to.eql([300n, 600n]);
      },
    },
    {
      name: "adds the start amount and the rate to what the scheduler is allowed",
      script: `batch (
  superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --start-amount 100e18
  superfluid:schedule-flow 100 ${XDAIX} to ${SOME_ADDRESS} --start ${START} --start-amount 200e18
)`,
      validate: (actions) => {
        const calls = (actions[0] as any).actions.map(({ data }: any) => data);
        // increaseAllowance: the token has it.
        expect(
          calls
            .filter((data: string) => data.startsWith("0x39509351"))
            .map((data: string) => BigInt(`0x${data.slice(74)}`) / 10n ** 18n),
        ).to.eql([100n, 200n]);
        const grants = decodeFunctionData({
          abi: forwarderAbi,
          data: calls.findLast((data: string) =>
            data.startsWith(toFunctionSelector(forwarderAbi[0])),
          ),
        });
        expect(grants.args[3]).to.eq(200n);
      },
    },
    {
      name: "a written allowance is of the tokens, and the rate is still added",
      script: `superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --start-amount 100e18 --allowance 500e18`,
      validate: (actions) => {
        const calls = (actions as any[]).map(({ data }) => data as string);
        expect(
          calls
            .filter((data) => data.startsWith("0x095ea7b3"))
            .map((data) => BigInt(`0x${data.slice(74)}`) / 10n ** 18n),
        ).to.eql([500n]);
        const grant = decodeFunctionData({
          abi: forwarderAbi,
          data: calls.find((data) =>
            data.startsWith(toFunctionSelector(forwarderAbi[0])),
          ) as `0x${string}`,
        });
        expect(grant.args[3]).to.eq(100n);
      },
    },
    {
      name: "a schedule that replaces another frees its start amount",
      script: `superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --start-amount 100e18 --allowance exact
superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --start-amount 200e18 --allowance exact`,
      validate: (actions) => {
        const amounts = (actions as any[])
          .filter(({ data }) => data.startsWith("0x095ea7b3"))
          .map(({ data }) => BigInt(`0x${data.slice(74)}`) / 10n ** 18n);
        expect(amounts).to.eql([100n, 200n]);
      },
    },
    {
      name: "schedules and unschedules on a fork",
      script: `load sim
sim:fork --using revm (
  sim:set-balance @me 20000e18
  superfluid:wrap 10000e18 into xDAIx
  superfluid:schedule-flow 1000e18/mo xDAIx to ${RECEIVER} --start ${START} --end ${END}
  superfluid:unschedule-flow xDAIx to ${RECEIVER}
)`,
      validate: () => {
        // Reaching this point means the grant, schedule and unschedule all
        // executed on the fork.
      },
    },
  ],
  errorCases: [
    {
      name: "still requires whole wei for a rate written without a time unit",
      script: `superfluid:schedule-flow 1.5 ${XDAIX} to ${RECEIVER} --end ${END}`,
      error: "takes a whole number",
    },
    ...[START, START - 1].map((end) => ({
      name: `refuses an invalid end ${end} before any grant`,
      script: `superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --end ${end}`,
      error: "--end must be later than --start",
    })),
    {
      name: "requires a start date for the start window",
      script: `superfluid:schedule-flow 0 ${XDAIX} to ${RECEIVER} --start-window 1d --end ${END}`,
      error: "--start-window requires --start",
    },
    {
      name: "does not read negative dust as a request to stop",
      script: `superfluid:schedule-flow -1/y ${XDAIX} to ${RECEIVER} --end ${END}`,
      error: "<rate> must not round to zero",
    },
    {
      name: "does not read positive dust as a request to stop",
      script: `superfluid:schedule-flow 1/y ${XDAIX} to ${RECEIVER} --end ${END}`,
      error: "<rate> must not round to zero",
    },
    {
      name: "has no tokens to allow without a start amount",
      script: `superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --allowance 500e18`,
      error:
        "--allowance takes an amount or unlimited only with --start-amount",
    },
    {
      name: "should require --start or --end",
      script: `superfluid:schedule-flow 1000e18/mo ${XDAIX} to ${RECEIVER}`,
      error: "at least one of --start or --end",
    },
    {
      name: "should reject --start-amount without --start",
      script: `superfluid:schedule-flow 1000e18/mo ${XDAIX} to ${RECEIVER} --end ${END} --start-amount 100e18`,
      error: "--start-amount requires --start",
    },
    {
      name: "should reject a zero rate for a start schedule",
      script: `superfluid:schedule-flow 0 ${XDAIX} to ${RECEIVER} --start ${START}`,
      error: "greater than zero",
    },
  ],
  docCases: [
    {
      description:
        "Schedule a salary stream to open on Jan 1st 2034 and close a year later, run by Superfluid keepers",
      code: `superfluid:schedule-flow 1000e18/mo xDAIx to 0x8790B75cF2BD36a2502A24e0E16AA1B23eBeBC71 --start 2019686400 --end 2051222400`,
    },
  ],
});

it("adds to the operator allowance there is in a smart batch", async () => {
  await withNexus(getPublicClient(), getWalletClients()[0], async (address) => {
    const interpreter = new Interpreter(evml.registry, {
      account: address,
      chainId: 100,
      transports: getTransports(),
    });
    await interpreter.interpret(`load superfluid
load sim
sim:fork --using revm (
  sim:set-balance @me 100e18
  batch !(
    superfluid:grant-flow-operator ${XDAIX} to ${FLOW_SCHEDULER} --permissions "create,delete" --allowance 200
    superfluid:schedule-flow 100 ${XDAIX} to ${RECEIVER} --start ${START} --end ${END}
  )
  set [_ $amount] @get(${CFA_FORWARDER} "getFlowOperatorPermissions(address,address,address)(uint8,int96)" ${XDAIX} @me ${FLOW_SCHEDULER})
  sim:expect @bool($amount == 300)
  batch !(
    superfluid:grant-flow-operator ${XDAIX} to ${FLOW_SCHEDULER} --permissions "create" --allowance 10
    superfluid:schedule-flow ${XDAIX}::!{decimals()(uint8)} ${XDAIX} to ${SOME_ADDRESS} --start ${START} --end ${END}
  )
  set [$permissions $topup] @get(${CFA_FORWARDER} "getFlowOperatorPermissions(address,address,address)(uint8,int96)" ${XDAIX} @me ${FLOW_SCHEDULER})
  sim:expect @bool($permissions == 5)
  sim:expect @bool($topup == 28)
)`);
  });
}, 30000);
