import "../../setup";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import type { Address } from "viem";
import { parseAbi } from "viem";
import {
  GNO,
  HONEYSWAP_ROUTER,
  SUSHISWAP_ROUTER,
  SUSHISWAP_WXDAI_GNO,
  WXDAI,
} from "../../fixtures";

const routerAbi = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
]);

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

describeHelper("@swaps:quote", {
  module: "swaps",
  cases: [
    {
      name: "matches the router's quote on the source only: names",
      input: `@swaps:quote(100e18 ${WXDAI} ${GNO} only:[honeyswap])`,
      validate: async (result) => {
        const expected = await quoteOut(
          HONEYSWAP_ROUTER,
          [WXDAI, GNO],
          100n * 10n ** 18n,
        );
        expect(String(result)).to.eq(expected.toString());
      },
    },
    {
      name: "quotes the route via: gives",
      input: `@swaps:quote(100e18 ${WXDAI} ${GNO} via:[[pool:${SUSHISWAP_WXDAI_GNO}]])`,
      validate: async (result) => {
        const expected = await quoteOut(
          SUSHISWAP_ROUTER,
          [WXDAI, GNO],
          100n * 10n ** 18n,
        );
        expect(String(result)).to.eq(expected.toString());
      },
    },
    {
      name: "quotes at least what the better source's direct pair pays when none is named",
      input: `@swaps:quote(100e18 ${WXDAI} ${GNO})`,
      validate: async (result) => {
        const amount = 100n * 10n ** 18n;
        const [honey, sushi] = await Promise.all([
          quoteOut(HONEYSWAP_ROUTER, [WXDAI, GNO], amount),
          quoteOut(SUSHISWAP_ROUTER, [WXDAI, GNO], amount),
        ]);
        expect(BigInt(String(result)) >= (honey > sushi ? honey : sushi)).to.be
          .true;
      },
    },
  ],
  errorCases: [
    {
      name: "refuses to quote a zero input",
      input: `@swaps:quote(0 ${WXDAI} ${GNO})`,
      error: "must be greater than zero",
    },
    {
      name: "should fail on sources missing from the chain",
      input: `@swaps:quote(100e18 ${WXDAI} ${GNO} only:[uniswap-v2])`,
      error: "uniswap-v2 is not deployed on Gnosis",
    },
  ],
  docCases: [
    {
      description: "Print the expected GNO output for 100 WXDAI (on Gnosis)",
      code: 'print "GNO out:" @swaps:quote(100e18 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb)',
    },
  ],
});

describeHelper("@swaps:price", {
  module: "swaps",
  cases: [
    {
      name: "prices 1 whole tokenA in base units of tokenB",
      input: `@swaps:price(${WXDAI} ${GNO} only:[honeyswap])`,
      validate: async (result) => {
        const expected = await quoteOut(
          HONEYSWAP_ROUTER,
          [WXDAI, GNO],
          10n ** 18n,
        );
        expect(String(result)).to.eq(expected.toString());
      },
    },
  ],
  docCases: [
    {
      description: "Print the GNO price of 1 WXDAI (on Gnosis)",
      code: 'print "1 WXDAI in GNO:" @swaps:price(0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb)',
    },
  ],
});

describeHelper("@swaps:uniswapRoute", {
  module: "swaps",
  preamble: 'set $swaps:uniswapApiKey "test-key"\nswitch 1',
  cases: [
    {
      name: "returns the API's split route as paths weighed by what each takes",
      input:
        "@swaps:uniswapRoute(1e18 0x0000000000000000000000000000000000000000 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48)",
      validate: async (result) => {
        const paths = result as any[];
        expect(paths).to.have.length(2);
        expect(String(paths[0][0][1])).to.eq("300000000000000000");
        expect(paths[1][1][0]).to.eq("hops");
      },
    },
  ],
});

describeHelper("@swaps:uniswapRoute", {
  describeName: "Swaps > helpers > @swaps:uniswapRoute off its chains",
  module: "swaps",
  errorCases: [
    {
      name: "should fail on a chain the API does not route",
      input: `@swaps:uniswapRoute(1e18 ${WXDAI} ${GNO})`,
      error: "Uniswap's API does not route on Gnosis",
    },
  ],
});
