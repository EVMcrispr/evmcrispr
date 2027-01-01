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
import type { Address } from "viem";
import { decodeFunctionData, parseAbi } from "viem";
import { withNexus } from "../../../../../packages/test-utils/src/onchain/smart-account";
import {
  GNO,
  HONEYSWAP_ROUTER,
  HONEYSWAP_WXDAI_GNO,
  OTHER_ADDRESS,
  SOME_ADDRESS,
  SUSHISWAP_ROUTER,
  WXDAI,
  ZERO_ADDRESS,
} from "../../fixtures";

const routerAbi = parseAbi([
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
  "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
  "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
]);
const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const AMOUNT = 100n * 10n ** 18n;

async function quoteOut(
  router: Address,
  path: Address[],
  amountIn: bigint,
): Promise<bigint> {
  const amounts = await getPublicClient().readContract({
    address: router,
    abi: routerAbi,
    functionName: "getAmountsOut",
    args: [amountIn, path],
  });
  return amounts[amounts.length - 1];
}

function decodeSwap(action: any) {
  return decodeFunctionData({ abi: routerAbi, data: action.data });
}

describeCommand("swap", {
  describeName: "Swaps > commands > swap <amount> <tokenIn> to <tokenOut>",
  module: "swaps",
  preamble: "load swaps",
  cases: [
    {
      name: "swaps a token with auto-approve and default 0.5% slippage",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [honeyswap]`,
      setup: () => quoteOut(HONEYSWAP_ROUTER, [WXDAI, GNO], AMOUNT),
      validate: (actions, _interpreter, quoted: bigint) => {
        expect(actions).to.have.length(2);
        const [approve, swap] = actions as any[];

        expect(approve.to).to.eq(WXDAI);
        const { args: approvalArgs = [] } = decodeFunctionData({
          abi: erc20Abi,
          data: approve.data,
        });
        expect(approvalArgs).to.eql([HONEYSWAP_ROUTER, AMOUNT]);

        expect(swap.to).to.eq(HONEYSWAP_ROUTER);
        const { functionName, args = [] } = decodeSwap(swap);
        expect(functionName).to.eq("swapExactTokensForTokens");
        expect(args[0]).to.eq(AMOUNT);
        expect(args[1]).to.eq((quoted * 9950n) / 10000n);
        expect(args[2]).to.eql([WXDAI, GNO]);
        expect((args[3] as string).toLowerCase()).to.eq(
          TEST_ACCOUNT_ADDRESS.toLowerCase(),
        );
      },
    },
    {
      name: "swaps on SushiSwap when --only names it",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [sushiswap]`,
      validate: (actions) => {
        expect((actions.at(-1) as any).to).to.eq(SUSHISWAP_ROUTER);
      },
    },
    {
      name: "searches every source on the chain when none is named",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO}`,
      setup: async () => {
        const [honey, sushi] = await Promise.all([
          quoteOut(HONEYSWAP_ROUTER, [WXDAI, GNO], AMOUNT),
          quoteOut(SUSHISWAP_ROUTER, [WXDAI, GNO], AMOUNT),
        ]);
        return honey > sushi ? honey : sushi;
      },
      validate: (actions, _interpreter, best: bigint) => {
        const swap = actions.at(-1) as any;
        expect([HONEYSWAP_ROUTER, SUSHISWAP_ROUTER]).to.include(swap.to);
        const { args = [] } = decodeSwap(swap);
        // At least what the better direct pair pays, less the slippage.
        expect((args[1] as bigint) >= (best * 9950n) / 10000n).to.be.true;
      },
    },
    {
      name: "swaps through the pools --via gives, quoting them",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --via [[pool:${HONEYSWAP_WXDAI_GNO}]]`,
      setup: () => quoteOut(HONEYSWAP_ROUTER, [WXDAI, GNO], AMOUNT),
      validate: (actions, _interpreter, quoted: bigint) => {
        const swap = actions.at(-1) as any;
        expect(swap.to).to.eq(HONEYSWAP_ROUTER);
        const { args = [] } = decodeSwap(swap);
        expect(args[1]).to.eq((quoted * 9950n) / 10000n);
        expect(args[2]).to.eql([WXDAI, GNO]);
      },
    },
    {
      name: "takes a route given with --via and a bound without quoting",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --via [[pool:${HONEYSWAP_WXDAI_GNO}]] --min 1`,
      validate: (actions) => {
        const { args = [] } = decodeSwap(actions.at(-1));
        expect(args[1]).to.eq(1n);
      },
    },
    {
      name: "lets an explicit --min override the slippage-derived bound",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [honeyswap] --min 1`,
      validate: (actions) => {
        const { args = [] } = decodeSwap(actions.at(-1));
        expect(args[1]).to.eq(1n);
      },
    },
    {
      name: "does not round a tolerance below half a basis point up to one",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [honeyswap] --slippage 0.0049999999999999999999`,
      setup: () => quoteOut(HONEYSWAP_ROUTER, [WXDAI, GNO], AMOUNT),
      validate: (actions, _interpreter, quoted: bigint) => {
        expect(decodeSwap(actions.at(-1)).args?.[1]).to.eq(quoted);
      },
    },
    {
      name: "applies a custom --slippage percentage to the quote",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [honeyswap] --slippage 1`,
      setup: () => quoteOut(HONEYSWAP_ROUTER, [WXDAI, GNO], AMOUNT),
      validate: (actions, _interpreter, quoted: bigint) => {
        const { args = [] } = decodeSwap(actions.at(-1));
        expect(args[1]).to.eq((quoted * 9900n) / 10000n);
      },
    },
    {
      name: "skips the approve action with --no-approve true",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [honeyswap] --no-approve true`,
      validate: (actions) => {
        expect(actions).to.have.length(1);
        expect((actions[0] as any).to).to.eq(HONEYSWAP_ROUTER);
      },
    },
    {
      name: "sends the output to --to when given",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [honeyswap] --to ${SOME_ADDRESS}`,
      validate: (actions) => {
        const { args = [] } = decodeSwap(actions.at(-1));
        expect(args[3]).to.eq(SOME_ADDRESS);
      },
    },
    {
      name: "swaps the native token via the ETH router variant with no approve",
      script: `swaps:swap 1e18 ${ZERO_ADDRESS} to ${GNO} --only [honeyswap]`,
      validate: (actions) => {
        expect(actions).to.have.length(1);
        const action = actions[0] as any;
        expect(action.value).to.eq(10n ** 18n);
        const { functionName, args = [] } = decodeSwap(action);
        expect(functionName).to.eq("swapExactETHForTokens");
        expect(args[1]).to.eql([WXDAI, GNO]);
      },
    },
    {
      name: "swaps into the native token via the ETH router variant",
      script: `swaps:swap 100e18 ${GNO} to ${ZERO_ADDRESS} --only [honeyswap]`,
      validate: (actions) => {
        const { functionName, args = [] } = decodeSwap(actions.at(-1));
        expect(functionName).to.eq("swapExactTokensForETH");
        expect(args[2]).to.eql([GNO, WXDAI]);
      },
    },
    {
      name: "executes end-to-end inside sim:fork against the fork state",
      script: `load sim
sim:fork --using anvil (
  sim:set-balance @me 1000e18
  swaps:wrap 200e18
  swaps:swap 100e18 ${WXDAI} to ${GNO}
)`,
      validate: () => {
        // Reaching this point means the wrap, approve, and swap all
        // executed on the fork without reverting.
      },
    },
  ],
  errorCases: [
    {
      name: "refuses --min 0 before approving the swap",
      script: `swaps:swap 1e18 ${WXDAI} to ${GNO} --only [honeyswap] --min 0`,
      error: "--min must be greater than zero",
    },
    {
      name: "refuses --min @num(1 / 2) before approving the swap",
      script: `swaps:swap 1e18 ${WXDAI} to ${GNO} --only [honeyswap] --min @num(1 / 2)`,
      error: "--min must be greater than zero",
    },
    {
      name: "refuses --slippage 100 before approving the swap",
      script: `swaps:swap 1e18 ${WXDAI} to ${GNO} --only [honeyswap] --slippage 100`,
      error: "--min must be greater than zero",
    },
    {
      name: "refuses --deadline 1 before approving the swap",
      script: `swaps:swap 1e18 ${WXDAI} to ${GNO} --only [honeyswap] --deadline 1`,
      error: "--deadline has already passed",
    },
    {
      name: "should fail with an unknown source",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [quantumswap]`,
      error: "--only takes",
    },
    {
      name: "should fail when the source is not deployed on the chain",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [uniswap]`,
      error: "uniswap is not deployed on Gnosis",
    },
    {
      name: "should fail when both --only and --via are given",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --only [honeyswap] --via [[pool:${HONEYSWAP_WXDAI_GNO}]]`,
      error: "pass one of them",
    },
    {
      name: "should fail when the --via path does not end in the token bought",
      script: `swaps:swap 100e18 ${GNO} to ${OTHER_ADDRESS} --via [[pool:${HONEYSWAP_WXDAI_GNO}]]`,
      error: "ends in",
    },
    {
      name: "should fail when both tokens are the same",
      script: `swaps:swap 100e18 ${WXDAI} to ${WXDAI}`,
      error: "same token",
    },
    {
      name: "should point native-to-wrapped swaps at swaps:wrap",
      script: `swaps:swap 1e18 ${ZERO_ADDRESS} to ${WXDAI}`,
      error: "use swaps:wrap",
    },
    {
      name: "should fail when the keyword `to` is missing",
      script: `swaps:swap 100e18 ${WXDAI} from ${GNO}`,
      error: 'expected keyword "to"',
    },
    {
      name: "should fail when no liquidity path exists",
      script: `swaps:swap 1e18 ${SOME_ADDRESS} to ${OTHER_ADDRESS} --only [honeyswap]`,
      error: "no liquidity path",
    },
  ],
  docCases: [
    {
      description: "Swap 100 WXDAI for GNO on Honeyswap only (Gnosis)",
      code: "swaps:swap 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --only [honeyswap]",
    },
    {
      description:
        "Swap on the best route across the chain's sources, capping slippage at 1% of the quote",
      code: "swaps:swap 100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --slippage 1",
    },
    {
      description: "Swap 1 xDAI (native) for GNO, protected by @swaps:quote",
      code: "swaps:swap 1e18 0x0000000000000000000000000000000000000000 to 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb --min @swaps:quote(1e18 0x0000000000000000000000000000000000000000 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb)",
    },
  ],
});

it("uses the pre-approval recipient, limit and deadline on a live swap", async () => {
  await withNexus(getPublicClient(), getWalletClients()[0], async (address) => {
    const interpreter = new Interpreter(evml.registry, {
      account: address,
      chainId: 100,
      transports: getTransports(),
    });
    const before = `@bool!(${WXDAI}::!{allowance(address,address)(uint256) @sender ${HONEYSWAP_ROUTER}} == 0)`;
    await interpreter.interpret(`load swaps
load sim
sim:fork --using revm (
  sim:set-balance @me 100e18
  set $old @balance(${GNO} ${SOME_ADDRESS})
  batch !(
    swaps:wrap 5e18
    swaps:swap @balance!(${WXDAI} @sender) ${WXDAI} to ${GNO} --via [[pool:${HONEYSWAP_WXDAI_GNO}]] --min @ifElse!(${before} ? 1 : 0) --to @ifElse!(${before} ? ${SOME_ADDRESS} : @sender) --deadline @ifElse!(${before} ? 9999999999 : 1)
  )
  sim:expect @bool(@balance(${GNO} ${SOME_ADDRESS}) > $old)
)`);
  });
}, 30000);
