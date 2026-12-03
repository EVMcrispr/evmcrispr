import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import { parseUnits, toHex, zeroAddress } from "viem";
import { GNO, WXDAI } from "../fixtures";

/** Fake Delora execution target returned by the mocked quotes. */
export const DELORA_TARGET = "0x1111111111111111111111111111111111111111";
export const DELORA_DATA = "0xdeadbeef";
/** Mocked Delora rate: outputAmount = amount * RATE. */
export const DELORA_RATE = 2n;

export const deloraState = {
  requests: [] as Record<string, string>[],
  reset() {
    this.requests = [];
  },
};

export const balancerState = {
  queries: [] as string[],
  reset() {
    this.queries = [];
  },
};

export const BALANCER_POOL_ID =
  "0x8189c4c96826d016a99986394103dfa9ae41e7ee0002000000000000000000aa";
/** Mocked Balancer SOR rate: returnAmount = amount * RATE (exact-in). */
export const BALANCER_RATE = 3n;

export const swapServiceHandlers = [
  // Delora aggregator: deterministic 1:2 rate, minOutput derived from the
  // requested slippage exactly like the real API.
  http.get("https://api.delora.build/v1/quotes", ({ request }) => {
    const url = new URL(request.url);
    const params = Object.fromEntries(url.searchParams.entries());
    deloraState.requests.push(params);

    const amount = BigInt(params.amount);
    const slippageBps = BigInt(Math.round(Number(params.slippage) * 10000));
    const output = amount * DELORA_RATE;
    const minOutput = output - (output * slippageBps) / 10000n;
    const nativeIn = params.originCurrency === zeroAddress;

    return HttpResponse.json({
      inputAmount: amount.toString(),
      outputAmount: output.toString(),
      minOutputAmount: minOutput.toString(),
      adapter: "TEST",
      calldata: {
        to: DELORA_TARGET,
        data: DELORA_DATA,
        value: nativeIn ? toHex(amount) : "0x00",
      },
      approvalAddress: DELORA_TARGET,
      fees: { total: { amount: "0" }, breakdown: [] },
      warnings: [],
    });
  }),

  // Balancer SOR (GraphQL, arguments inlined in the query string).
  http.post("https://api-v3.balancer.fi/", async ({ request }) => {
    const { query } = (await request.json()) as { query: string };
    balancerState.queries.push(query);

    const human = query.match(/swapAmount: "([\d.]+)"/)?.[1] ?? "0";
    const exactOut = query.includes("EXACT_OUT");
    const raw = parseUnits(human, 18); // WXDAI and GNO both use 18 decimals
    const returnAmount = exactOut ? raw / BALANCER_RATE : raw * BALANCER_RATE;

    return HttpResponse.json({
      data: {
        sorGetSwapPaths: {
          swapAmountRaw: raw.toString(),
          returnAmountRaw: returnAmount.toString(),
          swaps: [
            {
              // GIVEN_IN steps carry the input amount, GIVEN_OUT steps the
              // output amount — both equal the exact (raw) side here.
              poolId: BALANCER_POOL_ID,
              assetInIndex: 0,
              assetOutIndex: 1,
              amount: raw.toString(),
              userData: "0x",
            },
          ],
          tokenAddresses: [WXDAI.toLowerCase(), GNO.toLowerCase()],
        },
      },
    });
  }),
];
