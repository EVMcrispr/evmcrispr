import { describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "../../src";
import { UNISWAP_V2, UNISWAP_V3 } from "../../src/addresses";
import { makeV2Venue } from "../../src/venues/lib/v2";
import { quoteV3, type V3Route } from "../../src/venues/lib/v3";

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address;
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" as Address;
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address;
const PAIR = "0x0000000000000000000000000000000000000Fa1" as Address;

// The bounds a V3 swap without a price limit runs to.
const MIN_SQRT_RATIO = 4295128739n;
const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;
const MID_PRICE = 2n ** 96n;

/** A client stub answering Multicall3 batches by its own readContract. */
function withMulticall(client: {
  readContract: (call: any) => Promise<unknown>;
}) {
  const full = {
    ...client,
    getGasPrice: async () => 0n,
    multicall: async ({ contracts }: { contracts: any[] }) =>
      Promise.all(
        contracts.map((call) =>
          client.readContract(call).then(
            (result) => ({ status: "success", result }),
            () => ({ status: "failure" }),
          ),
        ),
      ),
  };
  return { getClient: async () => full } as unknown as Swaps;
}

const key = (a: Address, b: Address) => `${a}>${b}`.toLowerCase();

/** A V3 quoter: each pool answers with an output and the price it ends at. */
function v3Module(pools: Record<string, Record<number, [bigint, bigint]>>) {
  const client = {
    getCode: async () => "0x60",
    readContract: async ({ args }: any) => {
      const p = args[0];
      const pool = pools[key(p.tokenIn, p.tokenOut)]?.[p.fee];
      if (!pool) throw new Error("no pool");
      const [amount, priceAfter] = pool;
      // Exact input: the output; exact output: the input the pool asks for.
      return [amount, priceAfter, 1, 100000n];
    },
  };
  return withMulticall(client);
}

/** A V2 router: getAmountsOut by path, and the pairs its factory knows. */
function v2Module(
  outputs: Record<string, bigint>,
  inputs: Record<string, bigint> = {},
) {
  const client = {
    getCode: async () => "0x60",
    readContract: async ({ functionName, args }: any) => {
      if (functionName === "getPair") {
        const known = Object.keys({ ...outputs, ...inputs }).some((path) =>
          path.includes(key(args[0], args[1])),
        );
        const reverse = Object.keys({ ...outputs, ...inputs }).some((path) =>
          path.includes(key(args[1], args[0])),
        );
        return known || reverse ? PAIR : zeroAddress;
      }
      const path = (args[1] as Address[]).join(">").toLowerCase();
      if (functionName === "getAmountsOut") {
        const out = outputs[path];
        if (out === undefined) throw new Error("no path");
        return [args[0], out];
      }
      const inn = inputs[path];
      if (inn === undefined) throw new Error("no path");
      return [inn, args[0]];
    },
  };
  return withMulticall(client);
}

const exactIn = (amount: bigint) => ({
  chainId: 1,
  tokenIn: DAI,
  tokenOut: WBTC,
  amount,
  kind: "exactIn" as const,
});

describe("Swaps > venues > route choice", () => {
  it("V3 skips a pool that runs out of liquidity before taking the whole input", async () => {
    // The direct pool hands over all it holds, 0.0109 WBTC, for part of
    // the DAI: its price runs to the bound. The hop through WETH takes it all.
    const module = v3Module({
      [key(DAI, WBTC)]: { 3000: [1_095_199n, MAX_SQRT_RATIO - 1n] },
      [key(DAI, WETH)]: { 500: [400_000_000_000_000_000n, MID_PRICE] },
      [key(WETH, WBTC)]: { 500: [1_000_000n, MID_PRICE] },
    });
    const quote = await quoteV3(
      module,
      "UniswapV3",
      UNISWAP_V3,
      exactIn(1000n * 10n ** 18n),
    );
    expect((quote.route as V3Route).tokens).to.deep.eq([DAI, WETH, WBTC]);
    expect(quote.amountOut).to.eq(1_000_000n);
  });

  it("V3 also skips a pool that drains in the other direction", async () => {
    const module = v3Module({
      [key(DAI, WBTC)]: {
        3000: [1_095_199n, MIN_SQRT_RATIO + 1n],
        500: [900_000n, MID_PRICE],
      },
    });
    const quote = await quoteV3(
      module,
      "UniswapV3",
      UNISWAP_V3,
      exactIn(1000n * 10n ** 18n),
    );
    expect((quote.route as V3Route).fees).to.deep.eq([500]);
    expect(quote.amountOut).to.eq(900_000n);
  });

  it("V3 takes the route through WETH when it pays more than the direct pool", async () => {
    const module = v3Module({
      [key(DAI, WBTC)]: { 3000: [1_500_000n, MID_PRICE] },
      [key(DAI, WETH)]: { 500: [400_000_000_000_000_000n, MID_PRICE] },
      [key(WETH, WBTC)]: { 500: [1_947_065n, MID_PRICE] },
    });
    const quote = await quoteV3(
      module,
      "UniswapV3",
      UNISWAP_V3,
      exactIn(1000n * 10n ** 18n),
    );
    expect((quote.route as V3Route).tokens).to.deep.eq([DAI, WETH, WBTC]);
    expect(quote.amountOut).to.eq(1_947_065n);
  });

  it("V3 keeps the direct pool when it pays at least as much", async () => {
    const module = v3Module({
      [key(DAI, WBTC)]: { 500: [2_000_000n, MID_PRICE] },
      [key(DAI, WETH)]: { 500: [400_000_000_000_000_000n, MID_PRICE] },
      [key(WETH, WBTC)]: { 500: [1_947_065n, MID_PRICE] },
    });
    const quote = await quoteV3(
      module,
      "UniswapV3",
      UNISWAP_V3,
      exactIn(1000n * 10n ** 18n),
    );
    expect((quote.route as V3Route).tokens).to.deep.eq([DAI, WBTC]);
  });

  it("V3 takes the route that asks for less when buying an exact amount", async () => {
    const module = v3Module({
      [key(DAI, WBTC)]: { 3000: [900n * 10n ** 18n, MID_PRICE] },
      [key(WETH, WBTC)]: { 500: [300_000_000_000_000_000n, MID_PRICE] },
      [key(DAI, WETH)]: { 500: [520n * 10n ** 18n, MID_PRICE] },
    });
    const quote = await quoteV3(module, "UniswapV3", UNISWAP_V3, {
      ...exactIn(1_000_000n),
      kind: "exactOut",
    });
    expect((quote.route as V3Route).tokens).to.deep.eq([DAI, WETH, WBTC]);
    expect(quote.amountIn).to.eq(520n * 10n ** 18n);
  });

  it("V3 says there is no route when only drained pools answer", async () => {
    const module = v3Module({
      [key(DAI, WBTC)]: { 3000: [1_095_199n, MAX_SQRT_RATIO - 1n] },
    });
    const error = await quoteV3(
      module,
      "UniswapV3",
      UNISWAP_V3,
      exactIn(1000n * 10n ** 18n),
    ).then(
      () => undefined,
      (e) => e,
    );
    expect(error?.message).to.contain("UniswapV3 has no liquidity path");
  });

  it("V2 takes the pair through WETH when it pays more than the direct pair", async () => {
    const venue = makeV2Venue("UniswapV2", UNISWAP_V2);
    const module = v2Module({
      [`${DAI}>${WBTC}`.toLowerCase()]: 1_095_199n,
      [`${DAI}>${WETH}`.toLowerCase()]: 400_000_000_000_000_000n,
      [`${WETH}>${WBTC}`.toLowerCase()]: 1_947_065n,
    });
    const quote = await venue.quote(module, exactIn(1000n * 10n ** 18n));
    expect(quote.route).to.deep.eq([DAI, WETH, WBTC]);
    expect(quote.amountOut).to.eq(1_947_065n);
  });

  it("V2 builds a swap with --min on the route that pays more", async () => {
    const venue = makeV2Venue("UniswapV2", UNISWAP_V2);
    const module = v2Module({
      [`${DAI}>${WBTC}`.toLowerCase()]: 1_095_199n,
      [`${DAI}>${WETH}`.toLowerCase()]: 400_000_000_000_000_000n,
      [`${WETH}>${WBTC}`.toLowerCase()]: 1_947_065n,
    });
    const plan = await venue.buildSwap(
      module,
      {
        ...exactIn(1000n * 10n ** 18n),
        from: DAI,
        recipient: DAI,
        limit: 1_900_000n,
        slippageBps: 50,
        deadline: 1n,
      } as any,
      {} as any,
    );
    const data = JSON.stringify(plan.actions, (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    ).toLowerCase();
    expect(data).to.contain(WETH.slice(2).toLowerCase());
  });
});
