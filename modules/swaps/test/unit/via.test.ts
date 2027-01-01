import { describe, it } from "bun:test";
import { Num } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import type { Address, Hex } from "viem";
import { decodeFunctionData, parseAbi, zeroAddress } from "viem";
import type Swaps from "../../src";
import { SUSHISWAP_V2, UNISWAP_V3, UNISWAP_V4 } from "../../src/addresses";
import { buildRoute, quoteRoute } from "../../src/route/build";
import type { Hop } from "../../src/route/search";
import { resolveVia } from "../../src/route/via";

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" as Address;
const PAIR = "0x0000000000000000000000000000000000000Fa1" as Address;
const POOL = "0x0000000000000000000000000000000000000Fa3" as Address;
const HOOK = "0x0000000000000000000000000000000000004444" as Address;
const ME = "0x1111111111111111111111111111111111111111" as Address;

interface Pool {
  factory: Address;
  token0: Address;
  token1: Address;
  fee?: number;
}

/** A chain of pools, the pairs and pools each factory knows, and whether
 *  V4 pools are initialised. */
function chain(
  pools: Record<string, Pool>,
  known: Record<string, Address> = {},
  v4Initialised = true,
) {
  const read = ({ address, functionName, args }: any): unknown => {
    const pool = pools[address.toLowerCase()];
    if (functionName === "getPair" || functionName === "getPool")
      return known[address.toLowerCase()] ?? zeroAddress;
    if (functionName === "extsload")
      return v4Initialised ? `0x${"00".repeat(31)}01` : `0x${"00".repeat(32)}`;
    if (!pool) throw new Error("no code");
    const value = pool[functionName as keyof Pool];
    if (value === undefined) throw new Error("revert");
    void args;
    return value;
  };
  const client = {
    readContract: async (call: any) => read(call),
    multicall: async ({ contracts }: { contracts: any[] }) =>
      contracts.map((c) => {
        try {
          return { status: "success", result: read(c) };
        } catch {
          return { status: "failure" };
        }
      }),
  };
  return { getClient: async () => client } as unknown as Swaps;
}

const v3Pool = {
  [POOL.toLowerCase()]: {
    factory: UNISWAP_V3[1].factory,
    token0: USDC,
    token1: WETH,
    fee: 500,
  },
};
const v3Known = { [UNISWAP_V3[1].factory.toLowerCase()]: POOL };

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: Error) => e.message,
  );

describe("Swaps > --via", () => {
  it("does not truncate a pool fee to a different fee tier", async () => {
    const hop = [
      ["out", USDC],
      ["fee", Num("500.5")],
      ["tickSpacing", 10n],
    ];
    expect(
      await refusal(resolveVia(chain({}), 1, WETH, USDC, [hop])),
    ).to.contain("fee must be a whole number");
  });

  it("rejects duplicated pool fields instead of selecting the last pool", async () => {
    const hop = [
      ["pool", PAIR],
      ["pool", POOL],
    ];
    expect(
      await refusal(resolveVia(chain(v3Pool, v3Known), 1, WETH, USDC, [hop])),
    ).to.contain("duplicate pool");
  });

  it("reads a V3 pool's tokens and fee, and its source from its factory", async () => {
    const route = await resolveVia(
      chain(v3Pool, v3Known),
      1,
      zeroAddress,
      USDC,
      [[["pool", POOL]]],
    );
    expect(route.paths[0].hops).to.deep.eq([
      {
        protocol: "v3",
        source: "uniswap-v3",
        tokenIn: WETH,
        tokenOut: USDC,
        fee: 500,
        tickSpacing: 0,
      },
    ]);
  });

  it("takes a pool as its bare address", async () => {
    const route = await resolveVia(chain(v3Pool, v3Known), 1, WETH, USDC, [
      POOL,
    ]);
    expect(route.paths[0].hops[0].source).to.eq("uniswap-v3");
  });

  it("refuses a pool its factory does not know", async () => {
    const message = await refusal(
      resolveVia(chain(v3Pool), 1, WETH, USDC, [[["pool", POOL]]]),
    );
    expect(message).to.contain(
      "uniswap-v3's factory does not know 0x0000000000000000000000000000000000000Fa3",
    );
  });

  it("refuses a pool from a factory no source has", async () => {
    const pools = {
      [PAIR.toLowerCase()]: { factory: ME, token0: USDC, token1: WETH },
    };
    const message = await refusal(
      resolveVia(chain(pools), 1, WETH, USDC, [[["pool", PAIR]]]),
    );
    expect(message).to.contain("which is no swap source's on Ethereum");
  });

  it("refuses a pool that does not trade the token the path holds", async () => {
    const message = await refusal(
      resolveVia(chain(v3Pool, v3Known), 1, WBTC, USDC, [[["pool", POOL]]]),
    );
    expect(message).to.contain("does not trade");
  });

  it("refuses a path that does not end in the token bought", async () => {
    const message = await refusal(
      resolveVia(chain(v3Pool, v3Known), 1, WETH, WBTC, [[["pool", POOL]]]),
    );
    expect(message).to.contain("ends in");
  });

  it("checks that a V4 pool is initialised, hooks included", async () => {
    const hop = [
      ["out", USDC],
      ["fee", Num.fromBigInt(3000n)],
      ["tickSpacing", Num.fromBigInt(60n)],
      ["hooks", HOOK],
    ];
    const route = await resolveVia(chain({}), 1, zeroAddress, USDC, [hop]);
    expect(route.paths[0].hops[0]).to.include({
      protocol: "v4",
      tokenIn: zeroAddress,
      hooks: HOOK,
    });
    const message = await refusal(
      resolveVia(chain({}, {}, false), 1, zeroAddress, USDC, [hop]),
    );
    expect(message).to.contain("there is no V4 pool");
  });

  it("finds a V2 pair's source among the chain's forks", async () => {
    const pools = {
      [PAIR.toLowerCase()]: {
        factory: SUSHISWAP_V2[1].factory,
        token0: USDC,
        token1: WETH,
      },
    };
    const known = { [SUSHISWAP_V2[1].factory.toLowerCase()]: PAIR };
    const route = await resolveVia(chain(pools, known), 1, WETH, USDC, [PAIR]);
    expect(route.paths[0].hops[0]).to.include({
      protocol: "v2",
      source: "sushiswap-v2",
    });
  });
});

const urAbi = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
]);

const v3Hop = (tokenIn: Address, tokenOut: Address): Hop => ({
  protocol: "v3",
  source: "uniswap-v3",
  tokenIn,
  tokenOut,
  fee: 500,
  tickSpacing: 0,
});
const v4Hop = (tokenIn: Address, tokenOut: Address): Hop => ({
  protocol: "v4",
  source: "uniswap-v4",
  tokenIn,
  tokenOut,
  fee: 500,
  tickSpacing: 10,
});

const swapReq = (tokenIn: Address, tokenOut: Address) => ({
  chainId: 1,
  tokenIn,
  tokenOut,
  amount: 20n * 10n ** 18n,
  kind: "exactIn" as const,
  from: ME,
  recipient: ME,
  limit: 50_000_000n,
  deadline: 1n,
  skipApproval: true,
});

describe("Swaps > split routes", () => {
  it("requires positive weights before dividing a quote", async () => {
    const path = { share: 0n, hops: [v4Hop(USDC, WBTC)] };
    const request = { ...swapReq(USDC, WBTC), amount: 10n };
    expect(
      await refusal(quoteRoute(chain({}), { paths: [path, path] }, request)),
    ).to.contain("positive share");
  });

  it("rejects a share that rounded to zero before quoting or encoding a router sentinel", async () => {
    const route = {
      paths: [
        { share: 1n, hops: [v4Hop(USDC, WBTC)] },
        { share: 10n, hops: [v3Hop(USDC, WBTC)] },
      ],
    };
    const request = { ...swapReq(USDC, WBTC), amount: 10n };
    expect(await refusal(quoteRoute(chain({}), route, request))).to.contain(
      "path 1 receives zero",
    );
    expect(() => buildRoute(chain({}), route, request)).to.throw(
      "path 1 receives zero",
    );
  });

  it("runs each path on its share and sweeps what they deliver, bound by the minimum", () => {
    const plan = buildRoute(
      {} as Swaps,
      {
        paths: [
          { share: 3n, hops: [v3Hop(WETH, USDC), v3Hop(USDC, WBTC)] },
          { share: 17n, hops: [v4Hop(zeroAddress, WBTC)] },
        ],
      },
      swapReq(zeroAddress, WBTC),
    );
    const [action] = plan.actions as {
      to: Address;
      data: Hex;
      value: bigint;
    }[];
    expect(action.to).to.eq(UNISWAP_V4[1].universalRouter);
    expect(action.value).to.eq(20n * 10n ** 18n);
    const { args } = decodeFunctionData({ abi: urAbi, data: action.data });
    // WRAP_ETH 3 ETH, V3_SWAP_EXACT_IN, V4_SWAP on the rest, SWEEP.
    expect(args[0]).to.eq("0x0b001004");
    expect(args[1][0]).to.contain((3n * 10n ** 18n).toString(16));
  });

  it("refuses a split that would unwrap the input another path still needs", () => {
    expect(() =>
      buildRoute(
        {} as Swaps,
        {
          paths: [
            { share: 1n, hops: [v4Hop(zeroAddress, WBTC)] },
            { share: 1n, hops: [v3Hop(WETH, WBTC)] },
          ],
        },
        swapReq(WETH, WBTC),
      ),
    ).to.throw("converting the native currency would take another path's");
  });

  it("refuses a split of an exact output", () => {
    expect(() =>
      buildRoute(
        {} as Swaps,
        {
          paths: [
            { share: 1n, hops: [v4Hop(USDC, WBTC)] },
            { share: 1n, hops: [v4Hop(USDC, WBTC)] },
          ],
        },
        { ...swapReq(USDC, WBTC), kind: "exactOut" },
      ),
    ).to.throw("an exact-output swap takes one path");
  });
});
