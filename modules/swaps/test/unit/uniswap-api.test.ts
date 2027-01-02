import { afterEach, describe, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import { Num } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import Swaps from "../../src";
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

const module = (key: string | null = "test-key", signal?: AbortSignal) =>
  ({ getConfigBinding: () => key, context: { signal } }) as unknown as Swaps;

const req = {
  chainId: 1,
  tokenIn: zeroAddress,
  tokenOut: WBTC,
  amount: 20n * 10n ** 18n,
  kind: "exactIn" as const,
};

describe("Swaps > quote validation", () => {
  for (const [expression, reason] of [
    [`@swaps:quote(0 ${USDC} ${WBTC})`, "<amountIn> must be greater than zero"],
    [
      `@swaps:uniswapRoute(0 ${USDC} ${WBTC})`,
      "<amount> must be greater than zero",
    ],
    [
      `@swaps:quote(1 ${USDC} ${WBTC} only:[uniswap] via:[])`,
      "pass only: or via:, not both",
    ],
  ]) {
    it(`refuses ${expression} before looking for a route`, async () => {
      const requests = api(SPLIT);
      const runner = new Interpreter(createEvml().use(Swaps).registry, {
        account: USDC,
        chainId: 1,
      });
      const result = await runner
        .interpret(`load swaps
set $swaps:uniswapApiKey "test"
set $route ${expression}`)
        .catch((e) => e);
      expect(requests).to.have.length(0);
      expect(result).to.be.instanceOf(Error);
      expect(result.message).to.include(reason);
    });
  }
});

describe("Swaps > @swaps:uniswapRoute", () => {
  it("does not spend a user's API quota on editor previews", async () => {
    const requests = api(SPLIT);
    const workspace = createEvml().use(Swaps).workspace();
    await workspace.prewarm(`load swaps
set $swaps:uniswapApiKey "preview-test"
set $route @swaps:uniswapRoute(20e18 ${zeroAddress} ${WBTC})`);
    expect(requests).to.have.length(0);
  });

  it("does not submit a cancelled request", async () => {
    const requests = api(SPLIT);
    const signal = AbortSignal.abort(new Error("cancelled"));
    const result = await fetchUniswapRoute(module("key", signal), req).catch(
      (e) => e,
    );
    expect(requests).to.have.length(0);
    expect(result).to.equal(signal.reason);
  });

  for (const [label, route, reason] of [
    ["empty path", [[]], "empty path"],
    [
      "missing input",
      [[{ ...SPLIT[0][0], amountIn: undefined }], SPLIT[1]],
      "amountIn",
    ],
    [
      "a rounded JSON number",
      [[{ ...SPLIT[0][0], amountIn: 3e18 }], SPLIT[1]],
      "amountIn",
    ],
    [
      "wrong total",
      [[{ ...SPLIT[0][0], amountIn: "1" }], SPLIT[1]],
      "requested amount",
    ],
    [
      "invalid pool address",
      [[{ ...SPLIT[0][0], address: "0xabc" }]],
      "pool address",
    ],
    ["invalid hook address", [[{ ...SPLIT[1][0], hooks: "bad" }]], "hooks"],
  ] as const) {
    it(`refuses an API route with ${label}`, async () => {
      api(route);
      const error = await fetchUniswapRoute(module(), req).then(
        () => undefined,
        (e) => e,
      );
      expect(error?.message).to.contain(reason);
    });
  }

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
