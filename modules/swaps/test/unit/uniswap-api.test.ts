import { afterEach, describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "../../src";
import uniswapApi from "../../src/venues/uniswap-api";

const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address;
const WBTC = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" as Address;
const SAFE = "0xE6C742d8D5838A84Cc7DaaeFD6415d4E83E93466" as Address;
const PROXY = "0x02E5be68D46DAc0B524905bfF209cf47EE6dB2a9" as Address;

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The Trading API: each quote answers with `quote(body)`; every request
 *  is recorded with its headers. */
function api({
  routing = "CLASSIC",
  output = 1_924_241n,
}: {
  routing?: string;
  output?: bigint;
} = {}) {
  const requests: { path: string; headers: Headers; body: any }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace("/v1", "");
    const body = JSON.parse(String(init.body));
    requests.push({ path, headers: new Headers(init.headers), body });
    if (path === "/quote") {
      const min =
        (output * BigInt(10_000 - body.slippageTolerance * 100)) / 10_000n;
      return Response.json({
        routing,
        quote: {
          input: { amount: body.amount, maximumAmount: body.amount },
          output: { amount: output.toString(), minimumAmount: min.toString() },
          slippage: body.slippageTolerance,
        },
      });
    }
    return Response.json({
      swap: { to: PROXY, data: "0x2894adf9", value: "0x00" },
    });
  }) as typeof fetch;
  return requests;
}

const module = (key: string | null = "test-key") =>
  ({ getConfigBinding: () => key }) as unknown as Swaps;

const swapRequest = (limit: bigint) =>
  ({
    chainId: 1,
    tokenIn: DAI,
    tokenOut: WBTC,
    amount: 1000n * 10n ** 18n,
    kind: "exactIn",
    from: SAFE,
    recipient: SAFE,
    limit,
    slippageBps: 50,
    deadline: 1_900_000_000n,
  }) as any;

describe("Swaps > venues > UniswapAPI", () => {
  it("asks for its key when none is set", async () => {
    api();
    const error = await uniswapApi.quote(module(null), swapRequest(0n)).then(
      () => undefined,
      (e) => e,
    );
    expect(error?.message).to.contain("set $swaps:uniswapApiKey");
  });

  it("asks for on-chain routes without Permit2, with its key", async () => {
    const requests = api();
    const quote = await uniswapApi.quote(module(), swapRequest(0n));
    expect(quote.amountOut).to.eq(1_924_241n);
    const [{ headers, body }] = requests;
    expect(headers.get("x-api-key")).to.eq("test-key");
    expect(headers.get("x-permit2-disabled")).to.eq("true");
    expect(body).to.include({
      type: "EXACT_INPUT",
      swapper: SAFE,
      routingPreference: "BEST_PRICE",
    });
    expect(body.protocols).to.deep.eq(["V2", "V3", "V4"]);
  });

  it("refuses an order that needs a signature", async () => {
    api({ routing: "DUTCH_V2" });
    const error = await uniswapApi.quote(module(), swapRequest(0n)).then(
      () => undefined,
      (e) => e,
    );
    expect(error?.message).to.contain(
      "DUTCH_V2 order, which needs a signature",
    );
  });

  it("asks again with the tolerance that keeps its minimum within --min, and approves its proxy", async () => {
    const requests = api();
    const limit = 1_900_000n; // 1.2597% under the quote: asked at 1.25%, rounded down
    const plan = await uniswapApi.buildSwap(
      module(),
      swapRequest(limit),
      {} as any,
    );
    const quotes = requests.filter((r) => r.path === "/quote");
    expect(quotes.map((q) => q.body.slippageTolerance)).to.deep.eq([0.5, 1.25]);
    const swap = requests.find((r) => r.path === "/swap");
    expect(swap?.body.deadline).to.eq(1_900_000_000);
    expect(plan.approvalTarget).to.eq(PROXY);
    expect(plan.approvalAmount).to.eq(1000n * 10n ** 18n);
    expect((plan.actions[0] as any).to).to.eq(PROXY);
  });

  it("pays a native input as the swap's value, with nothing to approve", async () => {
    api();
    const plan = await uniswapApi.buildSwap(
      module(),
      { ...swapRequest(1n), tokenIn: zeroAddress },
      {} as any,
    );
    expect(plan.approvalTarget).to.be.undefined;
  });
});
