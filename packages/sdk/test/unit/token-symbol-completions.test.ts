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
    `"USDC:${at("2")}"`,
    `"USDC:${at("3")}"`,
    `"eth:${at("4")}"`,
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

it("applies the current filter when reusing the same list", async () => {
  const ctx = context();
  for (const symbol of ["DAI", "USDC"]) {
    const items = await tokenSymbolCompletions(ctx, {
      ...list,
      accepts: (token) => token.symbol === symbol,
    });
    expect(items.map((item) => item.label)).toEqual(
      symbol === "DAI" ? ["DAI"] : ["USDC", "USDC"],
    );
  }
  expect(asked).toBe(1);
});

it("quotes Graphite's native symbol and symbols containing an option marker", async () => {
  globalThis.fetch = (async () =>
    Response.json({ tokens: [entry("X--Y", "1")] })) as unknown as typeof fetch;
  const items = await tokenSymbolCompletions(context(), {
    ...list,
    native: { name: "Graphite", symbol: "@G" },
  });
  expect(items.map((item) => item.insertText)).toEqual(['"@G"', '"X--Y"']);
});

it("keeps the native currency when the token list is unavailable", async () => {
  globalThis.fetch = (async () => Response.error()) as unknown as typeof fetch;
  const items = await tokenSymbolCompletions(context(), {
    ...list,
    native: { name: "Ether", symbol: "ETH" },
  });
  expect(items.map((item) => item.insertText)).toEqual(["ETH"]);
});

it("offers nothing from a list that is not served over https", async () => {
  const url = "http://example.com/list.json";
  expect(await tokenSymbolCompletions(context(), { ...list, url })).toEqual([]);
  expect(asked).toBe(0);
});

it("does not offer tokens from a previous list on the same chain", async () => {
  const ctx = context();
  await tokenSymbolCompletions(ctx, list);
  expect(
    await tokenSymbolCompletions(ctx, {
      ...list,
      url: "http://example.com/list",
    }),
  ).toEqual([]);
  globalThis.fetch = (async () =>
    Response.json({ tokens: [entry("NEW", "8")] })) as unknown as typeof fetch;
  const items = await tokenSymbolCompletions(ctx, {
    ...list,
    url: "https://example.com/other",
  });
  expect(items.map((item) => item.label)).toEqual(["NEW"]);
});

it("quotes non-word symbols and skips malformed entries", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      tokens: [
        null,
        {},
        entry("true", "1"),
        entry("1e5", "2"),
        entry("--option", "3"),
        entry("USD\nT", "4"),
        entry("DAI", "z"),
        entry("USDC.e", "6"),
        entry(`OTHER:${at("7")}`, "8"),
        entry(at("7"), "9"),
      ],
    })) as unknown as typeof fetch;
  const items = await tokenSymbolCompletions(context(), list);
  expect(items.map((item) => item.insertText)).toEqual([
    '"true"',
    '"1e5"',
    '"--option"',
    "USDC.e",
    `"OTHER:${at("7")}:${at("8")}"`,
    `"${at("7")}:${at("9")}"`,
  ]);
});
