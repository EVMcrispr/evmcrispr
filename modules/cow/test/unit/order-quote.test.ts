import { describe, expect, it } from "bun:test";
import type { Address } from "viem";
import type { CowQuote } from "../../src/order/api";
import { fetchCowOrder, postOrder } from "../../src/order/api";
import { checkQuote, type OrderRequest } from "../../src/order/place";

const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d" as Address;
const GNO = "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb" as Address;
const OWNER = "0x1000000000000000000000000000000000000001" as Address;

const request: OrderRequest = {
  chainId: 100,
  tokenIn: WXDAI,
  tokenOut: GNO,
  amount: 100n * 10n ** 18n,
  kind: "exactIn",
  from: OWNER,
  limit: 1n,
  recipient: OWNER,
  deadline: 2_000_000_000n,
  allowance: "increase",
};

const quote = (over: Partial<CowQuote> = {}): CowQuote =>
  ({
    sellToken: WXDAI,
    buyToken: GNO,
    receiver: OWNER,
    sellAmount: (99n * 10n ** 18n).toString(),
    feeAmount: (10n ** 18n).toString(),
    buyAmount: "770000000000000000",
    validTo: 2_000_000_000,
    appData: `0x${"00".repeat(32)}`,
    kind: "sell",
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
    ...over,
  }) as CowQuote;

describe("Cow > order lookup", () => {
  const uid = `0x${"ab".repeat(56)}`;
  async function lookup(over: Record<string, unknown>) {
    const fetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      Response.json({
        uid,
        status: "fulfilled",
        executedSellAmount: "9007199254740993",
        executedBuyAmount: "23",
        ...over,
      })) as unknown as typeof fetch;
    try {
      return await fetchCowOrder(100, uid);
    } finally {
      globalThis.fetch = fetch;
    }
  }
  it("preserves exact amounts and accepts an open order with no fills", async () => {
    expect((await lookup({})).executedSellAmount).toBe(9007199254740993n);
    expect(
      (
        await lookup({
          status: "open",
          executedSellAmount: "0",
          executedBuyAmount: "0",
        })
      ).status,
    ).toBe("open");
  });
  for (const [field, value] of [
    ["uid", `0x${"cd".repeat(56)}`],
    ["status", "unknown"],
    ["executedSellAmount", 9007199254740992],
    ["executedBuyAmount", "-1"],
    ["executedBuyAmount", "0"],
    ["executedSellAmount", (1n << 256n).toString()],
  ] as const)
    it(`refuses an inconsistent ${field} (${value})`, async () => {
      await expect(lookup({ [field]: value })).rejects.toThrow(field);
    });
});

describe("Cow > the quote an order is built from", () => {
  it("rejects a buy quote whose total spend does not fit uint256", () => {
    expect(() =>
      checkQuote(
        quote({
          kind: "buy",
          sellAmount: ((1n << 256n) - 1n).toString(),
          buyAmount: "42",
          feeAmount: "1",
        }),
        { ...request, kind: "exactOut", amount: 42n },
        GNO,
      ),
    ).toThrow(/total spend/);
  });
  it("does not submit a signature if the run has stopped", async () => {
    let posts = 0;
    const fetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      posts++;
      return Response.json("0x00");
    }) as unknown as typeof fetch;
    const stopped = new Error("stopped");
    try {
      const order = {
        ...quote(),
        sellAmount: 100n,
        buyAmount: 1n,
        feeAmount: 0n,
      };
      await expect(
        postOrder(
          100,
          order,
          OWNER,
          "eip712",
          "0x12",
          AbortSignal.abort(stopped),
        ),
      ).rejects.toBe(stopped);
      expect(posts).toBe(0);
    } finally {
      globalThis.fetch = fetch;
    }
  });

  for (const [field, value] of [
    ["sellAmount", "-1"],
    ["buyAmount", "0"],
    ["feeAmount", "-1"],
    ["buyAmount", "0x12"],
    ["buyAmount", 9007199254740992],
    ["buyAmount", (1n << 256n).toString()],
  ] as const)
    it(`refuses an invalid ${field} (${value})`, () => {
      expect(() => checkQuote(quote({ [field]: value }), request, GNO)).toThrow(
        field,
      );
    });
  it("accepts a quote for the order asked, with no app data or the empty document", () => {
    expect(() => checkQuote(quote(), request, GNO)).not.toThrow();
    expect(() =>
      checkQuote(
        quote({
          appData:
            "0xb48d38f93eaa084033fc5970bf96e559c33c4cdc07d889ab00b4d63f9590739d",
        }),
        request,
        GNO,
      ),
    ).not.toThrow();
  });

  for (const [what, over] of [
    ["a sell token", { sellToken: GNO }],
    ["a buy token", { buyToken: WXDAI }],
    ["an order kind", { kind: "buy" }],
    ["a sell amount", { feeAmount: (2n * 10n ** 18n).toString() }],
    ["app data", { appData: `0x${"11".repeat(32)}` }],
  ] as const)
    it(`refuses a quote with ${what} other than asked`, () => {
      expect(() => checkQuote(quote(over as any), request, GNO)).toThrow(
        `quoted ${what} other than the order asked for`,
      );
    });

  it("refuses a buy quote for another amount", () => {
    expect(() =>
      checkQuote(
        quote({ kind: "buy", buyAmount: "1" }),
        { ...request, kind: "exactOut", amount: 10n ** 18n },
        GNO,
      ),
    ).toThrow("quoted a buy amount other than the order asked for");
  });
});
