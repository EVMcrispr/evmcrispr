import { afterEach, describe, it } from "bun:test";
import { Num } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "../../src";
import { fetchUniswapRoute } from "../../src/route/uniswap-api";
import { viaPaths } from "../../src/route/via";

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as Address;
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" as Address;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;
const HOOK = "0x0000000000000000000000000000000000004444" as Address;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const token = (address: Address) => ({ address });

// Routes shaped as the API answers them (mainnet, 2026-12-03).
const SPLIT = [
  [
    {
      type: "v3-pool",
      address: "0xe12959C09E80F3228c52C517CF70ea6Eb13D5e10",
      tokenIn: token(WETH),
      tokenOut: token(USDC),
      fee: "100",
      amountIn: "3000000000000000000",
    },
    {
      type: "v3-pool",
      address: "0xccEeF8a17d01E0097bD1AB51687754C86456363B",
      tokenIn: token(USDC),
      tokenOut: token(WBTC),
      fee: "100",
      amountOut: "8926188",
    },
  ],
  [
    {
      type: "v4-pool",
      address: "0x21c6",
      tokenIn: token(zeroAddress),
      tokenOut: token(WBTC),
      fee: "500",
      tickSpacing: "10",
      hooks: HOOK,
      amountIn: "17000000000000000000",
      amountOut: "50564979",
    },
  ],
];

/** The Trading API, answering every quote with `route`. */
function api(route: unknown, routing = "CLASSIC") {
  const requests: { headers: Headers; body: any }[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    requests.push({
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)),
    });
    return Response.json({ routing, quote: { route } });
  }) as typeof fetch;
  return requests;
}

const module = (key: string | null = "test-key") =>
  ({ getConfigBinding: () => key }) as unknown as Swaps;

const req = {
  chainId: 1,
  tokenIn: zeroAddress,
  tokenOut: WBTC,
  amount: 20n * 10n ** 18n,
  kind: "exactIn" as const,
};

describe("Swaps > @swaps:uniswapRoute", () => {
  it("asks for its key when none is set", async () => {
    api(SPLIT);
    const error = await fetchUniswapRoute(module(null), req).then(
      () => undefined,
      (e) => e,
    );
    expect(error?.message).to.contain("set $swaps:uniswapApiKey");
  });

  it("asks for a pool route over every version, with its key", async () => {
    const request = api(SPLIT);
    await fetchUniswapRoute(module(), req);
    const [{ headers, body }] = request;
    expect(headers.get("x-api-key")).to.eq("test-key");
    expect(body).to.include({
      type: "EXACT_INPUT",
      amount: "20000000000000000000",
      routingPreference: "BEST_PRICE",
    });
    expect(body.protocols).to.deep.eq(["V2", "V3", "V4"]);
  });

  it("reads what a V4 pool leaves out as none", async () => {
    const [, [v4]] = SPLIT as any[][];
    const { fee: _, tickSpacing: __, hooks: ___, ...bare } = v4;
    api([[bare]]);
    const [{ pools }] = viaPaths(await fetchUniswapRoute(module(), req));
    expect(pools).to.deep.eq([
      {
        in: zeroAddress,
        out: WBTC,
        fee: Num.fromBigInt(0n),
        tickSpacing: Num.fromBigInt(0n),
        hooks: zeroAddress,
      },
    ]);
  });

  it("returns a split route as paths weighed by what each takes", async () => {
    api(SPLIT);
    const via = await fetchUniswapRoute(module(), req);
    const paths = viaPaths(via);
    expect(paths.map((p) => p.share)).to.deep.eq([
      3n * 10n ** 18n,
      17n * 10n ** 18n,
    ]);
    expect(paths[0].pools).to.deep.eq([
      { pool: "0xe12959C09E80F3228c52C517CF70ea6Eb13D5e10" },
      { pool: "0xccEeF8a17d01E0097bD1AB51687754C86456363B" },
    ]);
    expect(paths[1].pools).to.deep.eq([
      {
        in: zeroAddress,
        out: WBTC,
        fee: Num.fromBigInt(500n),
        tickSpacing: Num.fromBigInt(10n),
        hooks: HOOK,
      },
    ]);
  });

  it("returns one path as its pools", async () => {
    api([SPLIT[0]]);
    const via = await fetchUniswapRoute(module(), req);
    expect(via).to.deep.eq([
      [["pool", "0xe12959C09E80F3228c52C517CF70ea6Eb13D5e10"]],
      [["pool", "0xccEeF8a17d01E0097bD1AB51687754C86456363B"]],
    ]);
    expect(viaPaths(via)).to.have.length(1);
  });

  it("refuses an answer that is an order, not a pool route", async () => {
    api(undefined, "DUTCH_V2");
    const error = await fetchUniswapRoute(module(), req).then(
      () => undefined,
      (e) => e,
    );
    expect(error?.message).to.contain(
      "DUTCH_V2 quote, which has no pool route",
    );
  });

  it("refuses a split exact output, which a swap cannot run", async () => {
    api(SPLIT);
    const error = await fetchUniswapRoute(module(), {
      ...req,
      kind: "exactOut",
    }).then(
      () => undefined,
      (e) => e,
    );
    expect(error?.message).to.contain("split this exact-output route");
  });
});
