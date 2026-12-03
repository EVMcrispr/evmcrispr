import { describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "../../src";
import {
  HONEYSWAP,
  SUSHISWAP_V2,
  UNISWAP_V2,
  UNISWAP_V3,
  UNISWAP_V4,
} from "../../src/addresses";
import { buildRoute, findRoute } from "../../src/route/build";
import { selectSources } from "../../src/sources";
import type { QuoteRequest } from "../../src/types";

/** The search over Uniswap's versions, as `--only` picks them. */
async function searchUniswap(
  module: Swaps,
  versions: ("v2" | "v3" | "v4")[],
  req: QuoteRequest,
) {
  const quote = await findRoute(
    module,
    req,
    versions.map((v) => `uniswap-${v}`),
  );
  return { ...quote, route: quote.route.paths[0] };
}

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address;
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" as Address;
const TOKEN = "0x00000000000000000000000000000000000070Ce" as Address;
const ETH = zeroAddress;

const MID_PRICE = 2n ** 96n;

type Pools = Partial<
  Record<
    "v2" | "v3" | "v4",
    Record<string, [amount: bigint, gas?: bigint, dry?: boolean]>
  >
>;

/** A fork whose pools answer every quote of a leg with a fixed amount. */
function chain(pools: Pools, gasPrice = 0n, maxBatch = Infinity) {
  const key = (a: string, b: string, fee?: number) =>
    `${a}>${b}${fee === undefined ? "" : `@${fee}`}`.toLowerCase();
  const asked = new Map<string, bigint>();
  const answer = (call: any): unknown => {
    const to = call.address.toLowerCase();
    if (to === UNISWAP_V2[1].router.toLowerCase()) {
      const [amount, path] = call.args;
      const hit = pools.v2?.[key(path[0], path[1])];
      if (!hit) throw new Error("no pair");
      return call.functionName === "getAmountsOut"
        ? [amount, hit[0]]
        : [hit[0], amount];
    }
    if (to === UNISWAP_V3[1].quoter.toLowerCase()) {
      const p = call.args[0];
      const hit = pools.v3?.[key(p.tokenIn, p.tokenOut, p.fee)];
      if (!hit) throw new Error("no pool");
      return [hit[0], MID_PRICE, 1, hit[1] ?? 100_000n];
    }
    if (to === UNISWAP_V4[1].quoter.toLowerCase()) {
      const { poolKey, zeroForOne, exactAmount } = call.args[0];
      const [a, b] = zeroForOne
        ? [poolKey.currency0, poolKey.currency1]
        : [poolKey.currency1, poolKey.currency0];
      const hit = pools.v4?.[key(a, b, poolKey.fee)];
      if (hit) {
        // A deep pool: the opposite quote of the check asks back exactly
        // what the first quote was for.
        const id = key(a, b, poolKey.fee);
        if (call.functionName === "quoteExactInputSingle") {
          const back = asked.get(`out:${id}`);
          asked.set(`in:${id}`, exactAmount);
          return [
            back !== undefined && exactAmount === hit[0] ? back : hit[0],
            hit[1] ?? 100_000n,
          ];
        }
        const back = asked.get(`in:${id}`);
        asked.set(`out:${id}`, exactAmount);
        // A dry pool gave its output for only part of the input.
        if (hit[2] && back !== undefined) return [back / 2n, 0n];
        return [
          back !== undefined && exactAmount === hit[0] ? back : hit[0],
          hit[1] ?? 100_000n,
        ];
      }
      throw new Error("no pool");
    }
    throw new Error(`unexpected call to ${to}`);
  };
  const client = {
    getCode: async () => "0x60",
    getGasPrice: async () => gasPrice,
    multicall: async ({ contracts }: { contracts: any[] }) => {
      // A call too big for the node: viem reports its one error for all.
      if (contracts.length > maxBatch) {
        const error = new Error("replay limit");
        return contracts.map(() => ({ status: "failure", error }));
      }
      return contracts.map((c) => {
        try {
          return { status: "success", result: answer(c) };
        } catch {
          return { status: "failure" };
        }
      });
    },
  };
  return { getClient: async () => client } as unknown as Swaps;
}

const exactIn = (tokenIn: Address, tokenOut: Address, amount: bigint) => ({
  chainId: 1,
  tokenIn,
  tokenOut,
  amount,
  kind: "exactIn" as const,
});

const k = (a: Address, b: Address, fee?: number) =>
  `${a}>${b}${fee === undefined ? "" : `@${fee}`}`.toLowerCase();

describe("Swaps > route search", () => {
  it("mixes versions: each hop on the pool that gives the most", async () => {
    const module = chain({
      v3: { [k(DAI, USDC, 100)]: [1000n * 10n ** 6n] },
      v4: { [k(USDC, WBTC, 500)]: [1_930_000n] },
      v2: { [k(DAI, WBTC)]: [1_500_000n] },
    });
    const { route, amountOut } = await searchUniswap(
      module,
      ["v2", "v3", "v4"],
      exactIn(DAI, WBTC, 1000n * 10n ** 18n),
    );
    expect(
      route.hops.map((h) => [h.protocol, h.tokenIn, h.tokenOut]),
    ).to.deep.eq([
      ["v3", DAI, USDC],
      ["v4", USDC, WBTC],
    ]);
    expect(amountOut).to.eq(1_930_000n);
  });

  it("goes through two common tokens when that pays more", async () => {
    const module = chain({
      v3: {
        [k(TOKEN, USDC, 3000)]: [990n * 10n ** 6n],
        [k(USDC, WETH, 500)]: [3n * 10n ** 17n],
        [k(WETH, WBTC, 500)]: [1_950_000n],
      },
      v2: { [k(TOKEN, WBTC)]: [1_000_000n] },
    });
    const { route } = await searchUniswap(
      module,
      ["v2", "v3", "v4"],
      exactIn(TOKEN, WBTC, 10n ** 18n),
    );
    expect(route.hops.map((h) => h.tokenOut)).to.deep.eq([USDC, WETH, WBTC]);
  });

  it("ranks routes by what they deliver once their gas is paid", async () => {
    // The long route pays 1% more but costs far more gas than that 1%.
    const pools: Pools = {
      v3: {
        [k(DAI, WBTC, 3000)]: [1_000_000n, 100_000n],
        [k(DAI, USDC, 100)]: [1000n * 10n ** 6n, 2_000_000n],
        [k(USDC, WBTC, 3000)]: [1_010_000n, 2_000_000n],
        // A price for gas: 0.01 WETH buys 33,000 sats.
        [k(WETH, WBTC, 500)]: [33_000n],
      },
    };
    const cheap = await searchUniswap(
      chain(pools, 0n),
      ["v3"],
      exactIn(DAI, WBTC, 1000n * 10n ** 18n),
    );
    expect(cheap.route.hops).to.have.length(2);
    const priced = await searchUniswap(
      chain(pools, 10n ** 9n),
      ["v3"],
      exactIn(DAI, WBTC, 1000n * 10n ** 18n),
    );
    expect(priced.route.hops).to.have.length(1);
  });

  it("weighs a mixed route against one version's route when gas makes the difference", async () => {
    // Mixing in the V4 pool gains 100 sats before gas; the Universal
    // Router's extra 50k gas costs 165 sats at 1 gwei (0.01 WETH buys
    // 33,000 sats), so V3 alone, through its own router, delivers more.
    const pools: Pools = {
      v3: {
        [k(DAI, USDC, 100)]: [1000n * 10n ** 6n],
        [k(USDC, WBTC, 500)]: [1_930_000n],
        [k(WETH, WBTC, 500)]: [33_000n],
      },
      v4: { [k(USDC, WBTC, 500)]: [1_930_100n] },
    };
    const free = await searchUniswap(
      chain(pools, 0n),
      ["v3", "v4"],
      exactIn(DAI, WBTC, 1000n * 10n ** 18n),
    );
    expect(free.route.hops.map((h) => h.protocol)).to.deep.eq(["v3", "v4"]);
    const priced = await searchUniswap(
      chain(pools, 10n ** 9n),
      ["v3", "v4"],
      exactIn(DAI, WBTC, 1000n * 10n ** 18n),
    );
    expect(priced.route.hops.map((h) => h.protocol)).to.deep.eq(["v3", "v3"]);
  });

  it("reads a batch the node refuses as a whole again in halves", async () => {
    const pools: Pools = {
      v3: { [k(DAI, WBTC, 3000)]: [1_000_000n] },
    };
    const { amountOut } = await searchUniswap(
      chain(pools, 0n, 3),
      ["v2", "v3", "v4"],
      exactIn(DAI, WBTC, 10n ** 18n),
    );
    expect(amountOut).to.eq(1_000_000n);
  });

  it("pays native ETH into a V4 pool that takes it, and WETH into V3", async () => {
    const module = chain({
      v4: { [k(ETH, USDC, 500)]: [3000n * 10n ** 6n] },
      v3: { [k(WETH, USDC, 500)]: [2900n * 10n ** 6n] },
    });
    const { route } = await searchUniswap(
      module,
      ["v2", "v3", "v4"],
      exactIn(ETH, USDC, 10n ** 18n),
    );
    expect(route.hops).to.deep.eq([
      {
        protocol: "v4",
        source: "uniswap-v4",
        tokenIn: ETH,
        tokenOut: USDC,
        fee: 500,
        tickSpacing: 10,
      },
    ]);
  });

  it("skips a V4 pool whose output costs only part of the input", async () => {
    const module = chain({
      v4: { [k(DAI, WBTC, 3000)]: [1_095_199n, 100_000n, true] },
      v3: { [k(DAI, WBTC, 500)]: [900_000n] },
    });
    const { route } = await searchUniswap(
      module,
      ["v3", "v4"],
      exactIn(DAI, WBTC, 1000n * 10n ** 18n),
    );
    expect(route.hops.map((h) => h.protocol)).to.deep.eq(["v3"]);
  });

  it("keeps an exact output on one version", async () => {
    const module = chain({
      v3: { [k(DAI, USDC, 100)]: [990n * 10n ** 18n] },
      v4: { [k(USDC, WBTC, 500)]: [900n * 10n ** 6n] },
      v2: { [k(DAI, WBTC)]: [1100n * 10n ** 18n] },
    });
    const { route } = await searchUniswap(module, ["v2", "v3", "v4"], {
      ...exactIn(DAI, WBTC, 1_000_000n),
      kind: "exactOut",
    });
    expect(route.hops.map((h) => h.protocol)).to.deep.eq(["v2"]);
  });

  it("says when no pool of any version connects the tokens", async () => {
    const error = await searchUniswap(
      chain({}),
      ["v2", "v3", "v4"],
      exactIn(DAI, WBTC, 10n ** 18n),
    ).then(
      () => undefined,
      (e) => e,
    );
    expect(error?.message).to.match(
      /uniswap-v2, uniswap-v3, uniswap-v4 has no liquidity path from .* to .* on/,
    );
  });
});

describe("Swaps > sources", () => {
  const GNO = "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb" as Address;
  const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d" as Address;

  /** Gnosis, where SushiSwap and Honeyswap each quote GNO for WXDAI. */
  function gnosis(out: { sushi?: bigint; honey?: bigint }) {
    const client = {
      getCode: async () => "0x60",
      getGasPrice: async () => 0n,
      multicall: async ({ contracts }: { contracts: any[] }) =>
        contracts.map((c) => {
          const [amount, path] = c.args ?? [];
          const direct =
            path?.length === 2 &&
            path[0].toLowerCase() === WXDAI.toLowerCase() &&
            path[1].toLowerCase() === GNO.toLowerCase();
          const hit =
            c.address === SUSHISWAP_V2[100].router
              ? out.sushi
              : c.address === HONEYSWAP[100].router
                ? out.honey
                : undefined;
          return direct && hit !== undefined
            ? { status: "success", result: [amount, hit] }
            : { status: "failure" };
        }),
    };
    return { getClient: async () => client } as unknown as Swaps;
  }
  const req = {
    chainId: 100,
    tokenIn: WXDAI,
    tokenOut: GNO,
    amount: 100n * 10n ** 18n,
    kind: "exactIn" as const,
  };

  it("searches every V2 fork on the chain in one pass", async () => {
    const { route } = await findRoute(gnosis({ sushi: 5n, honey: 7n }), req);
    expect(route.paths[0].hops[0].source).to.eq("honeyswap");
    const other = await findRoute(gnosis({ sushi: 9n, honey: 7n }), req);
    expect(other.route.paths[0].hops[0].source).to.eq("sushiswap-v2");
  });

  it("searches only the sources --only names, a family covering its versions", async () => {
    const { route } = await findRoute(gnosis({ sushi: 5n, honey: 7n }), req, [
      "sushiswap",
    ]);
    expect(route.paths[0].hops[0].source).to.eq("sushiswap-v2");
  });

  it("swaps a route on one fork through that fork's own router", async () => {
    const { route } = await findRoute(gnosis({ honey: 7n }), req);
    const plan = buildRoute(gnosis({}), route, {
      ...req,
      from: WXDAI,
      recipient: WXDAI,
      limit: 1n,
      deadline: 1n,
    });
    expect((plan.actions[0] as { to: Address }).to).to.eq(
      HONEYSWAP[100].router,
    );
  });

  it("refuses a route that mixes forks no router runs together", () => {
    const hop = (source: string, tokenIn: Address, tokenOut: Address) => ({
      protocol: "v2" as const,
      source,
      tokenIn,
      tokenOut,
      fee: 3000,
      tickSpacing: 0,
    });
    expect(() =>
      buildRoute(
        gnosis({}),
        {
          paths: [
            {
              hops: [
                hop("sushiswap-v2", WXDAI, USDC),
                hop("honeyswap", USDC, GNO),
              ],
            },
          ],
        },
        { ...req, from: WXDAI, recipient: WXDAI, limit: 1n, deadline: 1n },
      ),
    ).to.throw("cannot use sushiswap-v2's pools");
  });

  it("names the sources --only takes, and those on the chain", () => {
    expect(() => selectSources(100, ["quantumswap"])).to.throw(
      "--only takes honeyswap, sushiswap, sushiswap-v2, uniswap, uniswap-v2, uniswap-v3, uniswap-v4; got quantumswap",
    );
    expect(() => selectSources(100, ["uniswap"])).to.throw(
      "uniswap is not deployed on Gnosis (available: honeyswap, sushiswap, sushiswap-v2)",
    );
  });
});
