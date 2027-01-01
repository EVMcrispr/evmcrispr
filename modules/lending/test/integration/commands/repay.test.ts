import "../../setup";
import { it } from "bun:test";
import {
  expect,
  getPublicClient,
  getTransports,
  getWalletClients,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { describeCommand, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { decodeFunctionData, maxUint256, parseAbi } from "viem";
import { withNexus } from "../../../../../packages/test-utils/src/onchain/smart-account";
import { AAVE_POOL, SOME_ADDRESS, WXDAI } from "../../fixtures";

const poolAbi = parseAbi([
  "function repay(address asset, uint256 amount, uint256 interestRateMode, address onBehalfOf) returns (uint256)",
]);
const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
]);

function decodeRepay(action: any) {
  return decodeFunctionData({ abi: poolAbi, data: action.data });
}

describeCommand("repay", {
  describeName: "Lending > commands > repay <amount|max> <token>",
  module: "lending",
  preamble: "load lending",
  cases: [
    {
      name: "repays the numeric full-debt sentinel with a bounded allowance",
      script: `load sim
sim:fork --using revm (
  sim:set-balance @me 20000e18
  exec ${WXDAI} deposit() --value 10000e18
  lending:supply 5000e18 ${WXDAI}
  lending:borrow 1000e18 ${WXDAI}
  lending:repay ${maxUint256} ${WXDAI}
  sim:expect @bool(@lending:debt(@me ${WXDAI}) == 0)
  sim:expect @bool(@get(${WXDAI} "allowance(address,address)(uint256)" @me ${AAVE_POOL}) < 2e18)
)`,
      validate: () => {},
    },
    {
      name: "repays an explicit amount with an exact auto-approve",
      script: `lending:repay 100e18 ${WXDAI}`,
      validate: (actions) => {
        expect(actions).to.have.length(2);
        const [approve, repay] = actions as any[];

        expect(approve.to).to.eq(WXDAI);
        const { args: approvalArgs = [] } = decodeFunctionData({
          abi: erc20Abi,
          data: approve.data,
        });
        expect(approvalArgs).to.eql([AAVE_POOL, 100n * 10n ** 18n]);

        expect(repay.to).to.eq(AAVE_POOL);
        const { functionName, args = [] } = decodeRepay(repay);
        expect(functionName).to.eq("repay");
        expect(args[0]).to.eq(WXDAI);
        expect(args[1]).to.eq(100n * 10n ** 18n);
        expect(args[2]).to.eq(2n); // variable rate
        expect((args[3] as string).toLowerCase()).to.eq(
          TEST_ACCOUNT_ADDRESS.toLowerCase(),
        );
      },
    },
    {
      name: "skips the approve action with --no-approve true",
      script: `lending:repay 100e18 ${WXDAI} --no-approve true`,
      validate: (actions) => {
        expect(actions).to.have.length(1);
        expect((actions[0] as any).to).to.eq(AAVE_POOL);
      },
    },
    {
      name: "repays in a batch the debt that the batch itself takes",
      setup: (client) =>
        client.request({
          method: "anvil_setBalance" as never,
          params: [TEST_ACCOUNT_ADDRESS, "0x43c33c1937564800000"] as never,
        }),
      script: `batch (
  exec ${WXDAI} deposit() --value 10000e18
  lending:supply 5000e18 ${WXDAI}
  lending:borrow 1000e18 ${WXDAI}
  lending:repay max ${WXDAI}
)`,
      validate: (actions) => {
        const calls = (actions[0] as any).actions;
        const { args } = decodeFunctionData({
          abi: erc20Abi,
          data: calls.at(-2).data,
        });
        const debt = 1000n * 10n ** 18n;
        expect(args[0]).to.eq(AAVE_POOL);
        // The debt and a margin for its interest, never without end.
        expect(args[1] >= debt && args[1] < 2n * debt).to.eq(true);
        expect(decodeRepay(calls.at(-1)).args?.[1]).to.eq(maxUint256);
      },
    },
  ],
  errorCases: [
    {
      name: "should refuse in a batch a protocol that is not on the chain",
      script: `batch (
  exec ${WXDAI} "approve(address,uint256)" ${AAVE_POOL} 1
  lending:repay max ${WXDAI} --using CompoundV3
)`,
      error: "CompoundV3 is not available on",
    },
    {
      name: "checks decimal text before approving a partial repayment",
      script: `lending:repay "2.5" ${WXDAI}`,
      error: "whole number",
    },
    {
      name: "checks the numeric full-debt sentinel before approving on behalf of someone else",
      script: `lending:repay ${maxUint256} ${WXDAI} --on-behalf-of ${SOME_ADDRESS}`,
      error: "does not accept `max` together with --on-behalf-of",
    },
    {
      name: "should reject `max` when the account has no variable debt",
      script: `lending:repay max ${WXDAI}`,
      error: "no variable",
    },
    {
      name: "should reject `max` combined with --on-behalf-of",
      script: `lending:repay max ${WXDAI} --on-behalf-of ${SOME_ADDRESS}`,
      error: "does not accept `max` together with --on-behalf-of",
    },
    {
      name: "should reject barewords other than `max`",
      script: `lending:repay everything ${WXDAI}`,
      error: "must be a number or the keyword `max`",
    },
  ],
  docCases: [
    {
      description: "Repay 50 WXDAI of variable-rate debt on Aave v3 (Gnosis)",
      code: "lending:repay 50e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d",
    },
  ],
});

it("an explicit live repayment cannot turn into an unlimited approval", async () => {
  await withNexus(getPublicClient(), getWalletClients()[0], async (address) => {
    const interpreter = new Interpreter(evml.registry, {
      account: address,
      chainId: 100,
      transports: getTransports(),
    });
    await interpreter.interpret(`load lending
load sim
sim:fork --using revm (
  sim:set-balance @me 20000e18
  exec ${WXDAI} deposit() --value 10000e18
  lending:supply 5000e18 ${WXDAI}
  lending:borrow 1000e18 ${WXDAI}
  exec ${WXDAI} approve(address,uint256) ${SOME_ADDRESS} ${maxUint256}
  batch !(
    lending:repay ${WXDAI}::!{allowance(address,address)(uint256) @sender ${SOME_ADDRESS}} ${WXDAI}
  ) -?!> $failed
  sim:expect $failed
  sim:expect @bool(@lending:debt(@me ${WXDAI}) >= 1000e18)
  sim:expect @bool(@get(${WXDAI} "allowance(address,address)(uint256)" @me ${AAVE_POOL}) == 0)
  batch !(
    lending:repay max ${WXDAI}
  )
  sim:expect @bool(@lending:debt(@me ${WXDAI}) == 0)
)`);
  });
}, 30000);
