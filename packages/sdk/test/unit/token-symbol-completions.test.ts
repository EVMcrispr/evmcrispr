import { afterEach, beforeEach, expect, it } from "bun:test";
import { BindingsManager } from "../../src/BindingsManager";
import type { CompletionContext } from "../../src/types";
import { tokenSymbolCompletions } from "../../src/utils/tokenlist";

const at = (digit: string) => `0x${digit.repeat(40)}`;
const entry = (symbol: string, digit: string, chainId = 1) => ({
  symbol,
  name: `${symbol} token`,
  chainId,
  address: at(digit),
});
const tokens = [
  entry("DAI", "1"),
  entry("USDC", "2"),
  entry("USDC", "3"),
  entry("eth", "4"),
  entry("USD T", "5"),
  entry('a"b', "6"),
  entry("GNO", "7", 100),
];

const realFetch = globalThis.fetch;
let asked = 0;
beforeEach(() => {
  asked = 0;
  globalThis.fetch = (async () => {
    asked += 1;
    return Response.json({ tokens });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const context = () =>
  ({
    chainId: 1,
    cache: new BindingsManager(),
  }) as unknown as CompletionContext;
const list = { cacheKey: "list:1", url: "https://example.com/list.json" };

it("writes each symbol so that it stands for its token", async () => {
  const items = await tokenSymbolCompletions(context(), {
    ...list,
    native: { symbol: "ETH", name: "Ether" },
  });
  expect(items.map((item) => item.insertText)).toEqual([
    "ETH",
    "DAI",
    `USDC:${at("2")}`,
    `USDC:${at("3")}`,
    `eth:${at("4")}`,
    '"USD T"',
  ]);
});

it("offers only what is accepted, and asks for the list once", async () => {
  const ctx = context();
  const ask = () =>
    tokenSymbolCompletions(ctx, {
      ...list,
      accepts: (token) => token.symbol === "DAI",
    });
  const items = await ask();
  expect(items.map((item) => item.label)).toEqual(["DAI"]);
  expect(await ask()).toEqual(items);
  expect(asked).toBe(1);
});

it("offers nothing from a list that is not served over https", async () => {
  const url = "http://example.com/list.json";
  expect(await tokenSymbolCompletions(context(), { ...list, url })).toEqual([]);
  expect(asked).toBe(0);
});
