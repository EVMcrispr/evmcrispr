import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import { WXDAI } from "../fixtures";

export const cowState = {
  quoteRequests: [] as any[],
  orders: [] as any[],
  reset() {
    this.quoteRequests = [];
    this.orders = [];
  },
};

export const COW_MOCK_FEE = 10n ** 15n;
export const COW_MOCK_BUY_AMOUNT = 770000000000000000n;
export const COW_MOCK_SELL_AMOUNT = 130000000000000000000n;
export const COW_MOCK_UID = `0x${"ab".repeat(56)}`;

const ZERO_APP_DATA = `0x${"00".repeat(32)}`;

export const cowServiceHandlers = [
  // CoW orderbook on Gnosis ("xdai" slug).
  http.post("https://api.cow.fi/xdai/api/v1/quote", async ({ request }) => {
    const body = (await request.json()) as any;
    cowState.quoteRequests.push(body);
    const sell =
      body.kind === "sell"
        ? BigInt(body.sellAmountBeforeFee) - COW_MOCK_FEE
        : COW_MOCK_SELL_AMOUNT;
    const buy =
      body.kind === "sell"
        ? COW_MOCK_BUY_AMOUNT
        : BigInt(body.buyAmountAfterFee);
    return HttpResponse.json({
      quote: {
        sellToken: body.sellToken,
        buyToken: body.buyToken,
        receiver: body.receiver,
        sellAmount: sell.toString(),
        buyAmount: buy.toString(),
        validTo: body.validTo ?? 1900000000,
        appData: ZERO_APP_DATA,
        feeAmount: COW_MOCK_FEE.toString(),
        kind: body.kind,
        partiallyFillable: false,
        sellTokenBalance: "erc20",
        buyTokenBalance: "erc20",
        signingScheme: body.signingScheme ?? "eip712",
      },
      from: body.from,
      id: 1,
      verified: true,
      expiration: new Date(Date.now() + 60000).toISOString(),
    });
  }),
  http.post("https://api.cow.fi/xdai/api/v1/orders", async ({ request }) => {
    cowState.orders.push(await request.json());
    return HttpResponse.json(COW_MOCK_UID, { status: 201 });
  }),
  // An order's status: the last one posted, filled at its limit, so the
  // box that follows it ends at once.
  http.get("https://api.cow.fi/xdai/api/v1/orders/:uid", ({ params }) => {
    const order = cowState.orders.at(-1);
    // EthFlow places its order on-chain, so only its quote was posted.
    const quote = cowState.quoteRequests.at(-1);
    return HttpResponse.json({
      uid: params.uid,
      status: "fulfilled",
      executedSellAmount: order?.sellAmount ?? quote?.sellAmountBeforeFee,
      executedBuyAmount: order?.buyAmount ?? COW_MOCK_BUY_AMOUNT.toString(),
    });
  }),

  http.get(
    "https://api.cow.fi/:network/api/v1/token/:token/native_price",
    ({ params }) =>
      HttpResponse.json({
        price:
          String(params.token).toLowerCase() === WXDAI.toLowerCase()
            ? "1"
            : "1000000000000",
      }),
  ),
  http.post("https://programmatic-orders.cow.fi/graphql", () =>
    HttpResponse.json({
      data: { programmaticOrders: { items: [], totalCount: 0 } },
    }),
  ),
  http.get("https://api.cow.fi/:network/api/v2/trades", () =>
    HttpResponse.json([]),
  ),
  http.post("https://api.cow.fi/:network/api/v1/orders/by_uids", () =>
    HttpResponse.json([]),
  ),
];
