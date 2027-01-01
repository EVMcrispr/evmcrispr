import "../../setup";
import { it } from "bun:test";
import {
  expect,
  getPublicClient,
  getWalletClients,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { describeCommand, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  getMainnetForkTransports,
  installSelectorMock,
} from "@evmcrispr/test-utils/onchain";
import {
  decodeFunctionData,
  maxUint256,
  padHex,
  parseAbi,
  toFunctionSelector,
  toHex,
} from "viem";
import { withNexus } from "../../../../../packages/test-utils/src/onchain/smart-account";
import { COMPOUND_V3 } from "../../../src/addresses";
import { AAVE_POOL, SOME_ADDRESS, WXDAI, ZERO_ADDRESS } from "../../fixtures";

const poolAbi = parseAbi([
  "function withdraw(address asset, uint256 amount, address to) returns (uint256)",
]);

function decodeWithdraw(action: any) {
  return decodeFunctionData({ abi: poolAbi, data: action.data });
}

describeCommand("withdraw", {
  describeName: "Lending > commands > withdraw <amount|max> <token>",
  module: "lending",
  preamble: "load lending",
  cases: [
    {
      name: "does not open a Compound loan when withdrawing unsupplied base tokens",
      script: `load sim
sim:fork --using revm --on mainnet (
  set $comet 0xc3d688B66703497DAA19211EEdff47f25384cdc3
  set $weth 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2
  set $usdc 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
  sim:set-balance @me 100e18
  exec $weth deposit() --value 10e18
  exec $weth approve(address,uint256) $comet 10e18
  exec $comet supply(address,uint256) $weth 10e18
  lending:withdraw 500e6 $usdc --using CompoundV3 =?!> $refused
  sim:expect @bool(@get($comet "borrowBalanceOf(address)(uint256)" @me) == 0)
  sim:expect $refused
  lending:borrow 500e6 $usdc --using CompoundV3
  sim:expect @bool(@get($comet "borrowBalanceOf(address)(uint256)" @me) >= 500e6)
)`,
      validate: () => {},
      timeout: 120000,
    },
    {
      name: "withdraws an explicit amount to the connected account",
      script: `lending:withdraw 50e18 ${WXDAI}`,
      validate: (actions) => {
        expect(actions).to.have.length(1);
        const action = actions[0] as any;
        expect(action.to).to.eq(AAVE_POOL);
        const { functionName, args = [] } = decodeWithdraw(action);
        expect(functionName).to.eq("withdraw");
        expect(args[0]).to.eq(WXDAI);
        expect(args[1]).to.eq(50n * 10n ** 18n);
        expect((args[2] as string).toLowerCase()).to.eq(
          TEST_ACCOUNT_ADDRESS.toLowerCase(),
        );
      },
    },
    {
      name: "encodes `max` as uint256.max so the pool burns the full balance",
      script: `lending:withdraw max ${WXDAI}`,
      validate: (actions) => {
        const { args = [] } = decodeWithdraw(actions[0]);
        expect(args[1]).to.eq(maxUint256);
      },
    },
    {
      name: "sends the withdrawn tokens to --to when given",
      script: `lending:withdraw 50e18 ${WXDAI} --to ${SOME_ADDRESS}`,
      validate: (actions) => {
        const { args = [] } = decodeWithdraw(actions[0]);
        expect(args[2]).to.eq(SOME_ADDRESS);
      },
    },
  ],
  errorCases: [
    {
      name: "should reject barewords other than `max`",
      script: `lending:withdraw everything ${WXDAI}`,
      error: "must be a number or the keyword `max`",
    },
    {
      name: "should reject the native token",
      script: `lending:withdraw 50e18 ${ZERO_ADDRESS}`,
      error: "wrap the native token first",
    },
  ],
  docCases: [
    {
      description: "Withdraw 50 WXDAI from Aave v3 on Gnosis",
      code: "lending:withdraw 50e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d",
    },
    {
      description: "Withdraw the full WXDAI balance, accrued interest included",
      code: "lending:withdraw max 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d",
    },
  ],
});

it("checks a smart Compound withdrawal against the supplied balance at execution", async () => {
  const client = getPublicClient();
  await withNexus(client, getWalletClients()[0], async (address) => {
    const comet = COMPOUND_V3[1][0].comet;
    await installSelectorMock(client, comet, [
      { selector: toFunctionSelector("baseToken()"), data: padHex(WXDAI) },
      {
        selector: toFunctionSelector("balanceOf(address)"),
        data: toHex(7n, { size: 32 }),
      },
      { selector: toFunctionSelector("withdraw(address,uint256)"), data: "0x" },
    ]);
    const interpreter = new Interpreter(evml.registry, {
      account: address,
      chainId: 1,
      transports: getMainnetForkTransports(),
    });
    await interpreter.interpret(`load lending
load sim
sim:fork --using revm (
  sim:set-balance @me 100e18
  batch !(
    lending:withdraw ${comet}::!{balanceOf(address)(uint256) @me} ${WXDAI} --using CompoundV3
  )
  batch !(
    lending:withdraw 8 ${WXDAI} --using CompoundV3
  ) -?!> $failed
  sim:expect $failed
  switch --as 0x0000000000000000000000000000000000001234 (
    sim:set-balance @me 100e18
    batch (
      lending:withdraw 7 ${WXDAI} --using CompoundV3
    )
    batch (
      lending:withdraw 8 ${WXDAI} --using CompoundV3
    ) -?!> $insufficient
    sim:expect $insufficient
  )
)`);
  });
}, 30000);
