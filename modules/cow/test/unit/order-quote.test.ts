import { describe, expect, it } from "bun:test";
import type { Address } from "viem";
import type { CowQuote } from "../../src/order/api";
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

describe("Cow > the quote an order is built from", () => {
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
