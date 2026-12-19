import { describe, expect, it } from "bun:test";
import { type Address, maxUint256, zeroAddress } from "viem";
import { outsideText } from "../../src/utils/format";
import { Num } from "../../src/utils/Num";
import { readWords, type Words, words } from "../../src/utils/words";

const usdc = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

/** A chain where every token is `symbol`, read as `read` says. */
const chain = (
  symbol = "USDC",
  read: () => Promise<unknown> = async () => undefined,
) =>
  ({
    getChain: async () => ({
      nativeCurrency: { symbol: "xDAI", decimals: 18 },
    }),
    getClient: async () => ({
      readContract: async ({ functionName }: { functionName: string }) => {
        await read();
        return functionName === "decimals" ? 6 : symbol;
      },
    }),
  }) as any;

const read = (text: Words | string, module = chain()) =>
  readWords(text, module);

describe("words", () => {
  it("keeps the script's own text as it is written", async () => {
    const text = "@calc!($a[0] * 2) >= 1e18";
    expect(await read(words`Check ${words.script(text)}`)).toBe(
      `Check ${text}`,
    );
  });

  it.each([
    ["a link", "[x](http://e.vil)"],
    ["a tag", "<b>"],
    ["a new line", "one\n# two"],
    ["a right-to-left mark", "abc\u202Edef"],
    ["a long text", "x".repeat(5_000)],
  ])("cleans what is put in it: %s", async (_, value) => {
    expect(await read(words`a ${value} b`)).toBe(`a ${outsideText(value)} b`);
    expect(await read(words`${words.or(value, "a name")}`)).toBe(
      outsideText(value),
    );
    expect(await read(words.join([value]))).toBe(outsideText(value));
  });

  it("writes addresses whole, and numbers as numbers", async () => {
    expect(await read(words`to ${usdc}`)).toBe(`to ${usdc}`);
    expect(await read(words`${12n} of ${Num(3)} and ${4}`)).toBe(
      "12 of 3 and 4",
    );
  });

  it("leaves out what is missing, and what only the chain knows", async () => {
    expect(await read(words`a${undefined}${null}${{}}b`)).toBe("ab");
  });

  it("does not clean its own text again", async () => {
    const inner = words`**${"*x*"}**`;
    expect(await read(words`see ${inner}`)).toBe("see **x**");
  });

  it("says amounts, tokens and chains", async () => {
    const amount = (token: unknown, value: unknown) =>
      read(words.amount(token, value));
    expect(await amount(usdc, 100_000_000n)).toBe("100 USDC");
    expect(await amount(usdc, "max")).toBe("USDC");
    expect(await amount(usdc, maxUint256)).toBe("USDC");
    expect(await amount({}, 1n)).toBe("tokens");
    expect(await amount(zeroAddress, 15n * 10n ** 17n)).toBe("1.5 xDAI");
    expect(await read(words.token(usdc))).toBe("USDC");
    expect(await read(words.token({}))).toBe("a token");
    expect(await read(words.chain(100))).toBe("Gnosis");
  });

  it("cleans the symbol a contract gives itself", async () => {
    expect(
      await read(words.token(usdc as Address), chain("[x](http://e.vil)")),
    ).not.toContain("](");
  });

  it("has a stand-in for what only the chain knows", async () => {
    expect(await read(words.or({}, "an account"))).toBe("an account");
    expect(await read(words.or(undefined, "an account"))).toBe("an account");
    expect(await read(words.or("vitalik.eth", "an account"))).toBe(
      "vitalik.eth",
    );
  });

  it("links to web addresses only", async () => {
    const link = (label: string, url: string) => read(words.link(label, url));
    expect(await link("the [vote]", "https://a.example/b")).toBe(
      "[the vote](https://a.example/b)",
    );
    for (const url of ["javascript:alert(1)", "ipfs://x", "not a url"])
      expect(await link("x", url)).toBe("x");
    expect(await link("x", "https://a.example/) [y](https://e.vil")).toBe(
      "[x](https://a.example/%29%20%5By%5D%28https://e.vil)",
    );
  });

  it("writes a web address whole, and nothing else that looks like one", () => {
    expect(read(words.url("https://a.example/b/c.sol"))).toBe(
      "https://a.example/b/c.sol",
    );
    expect(read(words.url("https://a.example/<b>"))).not.toContain("<");
    expect(read(words.url("javascript://x"))).toBe("javascript:/x");
    expect(read(words.url("pkg@1.0.0/a.sol"))).toBe("pkg@1.0.0/a.sol");
  });

  it("joins a list", async () => {
    expect(await read(words.join(["a", "b", "c"]))).toBe("a, b and c");
    expect(await read(words.join(["a", words.token(usdc)], "or"))).toBe(
      "a or USDC",
    );
    expect(await read(words.join(["a"]))).toBe("a");
    expect(await read(words.join([]))).toBe("");
  });

  it("says the address of a token that cannot be read", async () => {
    const failing = chain("USDC", async () => {
      throw new Error("reverted");
    });
    expect(await read(words`Send ${words.token(usdc)}`, failing)).toBe(
      `Send ${usdc}`,
    );
  });

  it("is read at once when there is nothing to ask the chain", () => {
    expect(read("plain")).toBe("plain");
    expect(read(words`to ${usdc} on ${words.chain(100)}`)).toBe(
      `to ${usdc} on Gnosis`,
    );
  });

  it("does not wait over 3 seconds for a symbol, and keeps the rest", async () => {
    const started = Date.now();
    const stuck = chain("USDC", () => new Promise(() => {}));
    expect(
      await read(
        words`Send ${words.amount(usdc, 1n)}, then ${words.token(usdc)}`,
        stuck,
      ),
    ).toBe("Send tokens, then a token");
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});
