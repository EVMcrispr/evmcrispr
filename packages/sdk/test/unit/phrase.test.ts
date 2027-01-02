import { describe, expect, it } from "bun:test";
import { type Address, maxUint256, zeroAddress } from "viem";
import { rawParam } from "../../src/onchain/erc8211";
import { runtimeValue } from "../../src/onchain/smart";
import { outsideText } from "../../src/utils/format";
import { Num } from "../../src/utils/Num";
import {
  asWritten,
  chainName,
  functionName,
  isUnlimited,
  namedIn,
  type Phrase,
  phrase,
  readPhrase,
  standIn,
  tokenAmount,
  tokenSymbol,
  webLink,
} from "../../src/utils/phrase";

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

const read = (text: Phrase | string, module = chain()) =>
  readPhrase(text, module);

const live = runtimeValue(rawParam("0x"), { type: "address" }, "0x01");

describe("phrase", () => {
  it("puts its values where they are named", () => {
    expect(
      read(phrase("$a, $b and $a", { a: "one", b: phrase("$n", { n: 2n }) })),
    ).toBe("one, 2 and one");
    expect(read(phrase("Costs 5$ or $5"))).toBe("Costs 5$ or $5");
  });

  it("keeps the script's own text as it is written", () => {
    const check = asWritten("@calc!($a[0] * 2) >= 1e18");
    expect(read(phrase("Check $check", { check }))).toBe(
      "Check @calc!($a[0] * 2) >= 1e18",
    );
  });

  it.each([
    ["a link", "[x](http://e.vil)"],
    ["a tag", "<b>"],
    ["a new line", "one\n# two"],
    ["a right-to-left mark", "abc\u202Edef"],
    ["a long text", "x".repeat(5_000)],
    ["the name of another value", "$b"],
  ])("cleans what is put in it: %s", (_, value) => {
    expect(read(phrase("a $value $b", { value, b: 1 }))).toBe(
      `a ${outsideText(value)} 1`,
    );
    expect(read(phrase("$value", { value: [value] }))).toBe(outsideText(value));
  });

  it("does not clean its own text again", () => {
    const inner = phrase("**$name**", { name: "*x*" });
    expect(read(phrase("see $inner", { inner }))).toBe("see **x**");
  });

  it("writes addresses whole, long data cut, and numbers as numbers", () => {
    expect(read(phrase("to $usdc", { usdc }))).toBe(`to ${usdc}`);
    expect(read(phrase("$a of $b, $c", { a: 12n, b: Num(3), c: false }))).toBe(
      "12 of 3, false",
    );
    const data = `0x${"ab".repeat(100)}`;
    expect(read(phrase("$data", { data }))).toBe(`${data.slice(0, 66)}…`);
  });

  it("says a value that only the chain knows by its name", () => {
    expect(
      read(phrase("Grant $role to $newOwner", { role: live, newOwner: live })),
    ).toBe("Grant a role to a new owner");
    expect(read(phrase("Leave$until", { until: undefined }))).toBe("Leave");
    // Not "the pool a pool".
    expect(
      read(phrase("Add $n to the pool $pool.", { n: 1, pool: live })),
    ).toBe("Add 1 to the pool (known when it runs).");
  });

  it.each([
    ["account", "an account"],
    ["newOwner", "a new owner"],
    ["user", "a user"],
    ["unit", "a unit"],
    ["update", "an update"],
    ["token_id", "a token id"],
    ["merkle-root", "a merkle root"],
  ])("has an article for %s", (name, text) => {
    expect(standIn(name)).toBe(text);
  });

  it("joins a list, and keeps one inside it apart", () => {
    const list = (items: any) => read(phrase("$items", { items }));
    expect(list(["a", "b", "c"])).toBe("a, b and c");
    expect(list(["a"])).toBe("a");
    expect(list([])).toBe("");
    expect(list([[1n, 2n], "b"])).toBe("(1 and 2) and b");
  });

  it("names only what it was given", () => {
    const names = (text: string, given: string[]) =>
      namedIn(text, given).map((p) => (typeof p === "string" ? p : [p.name]));
    expect(names("$a-$b $c!", ["a", "b"])).toEqual([["a"], "-", ["b"], " $c!"]);
    expect(names("$fee-free $a!", ["fee", "a"])).toEqual([
      ["fee"],
      "-free ",
      ["a"],
    ]);
  });
});

describe("the values of a phrase", () => {
  it("takes a function's name from its signature", () => {
    expect(functionName("transfer(address,uint256)(bool)")).toBe("transfer");
    expect(functionName("function mint(uint256 amount)")).toBe("mint");
  });

  it("says amounts, tokens and chains", async () => {
    const amount = (token: unknown, value: unknown) =>
      read(tokenAmount(token, value));
    expect(await amount(usdc, 100_000_000n)).toBe("100 USDC");
    expect(await amount(usdc, "max")).toBe("USDC");
    expect(await amount(usdc, maxUint256)).toBe("USDC");
    expect(await amount({}, 1n)).toBe("tokens");
    expect(await amount(zeroAddress, 15n * 10n ** 17n)).toBe("1.5 xDAI");
    expect(await amount(async () => usdc, Num.fromBigInt(2_000_000n))).toBe(
      "2 USDC",
    );
    expect(await read(tokenSymbol(usdc))).toBe("USDC");
    expect(await read(tokenSymbol({}))).toBe("a token");
    expect(await read(chainName(100))).toBe("Gnosis");
    expect(isUnlimited(maxUint256)).toBe(true);
    expect(isUnlimited(live)).toBe(false);
  });

  it("cleans the symbol a contract gives itself", async () => {
    expect(
      await read(tokenSymbol(usdc as Address), chain("[x](http://e.vil)")),
    ).not.toContain("](");
  });

  it("links to web addresses only", () => {
    const link = (label: string, url: string) => read(webLink(url, label));
    expect(link("the [vote]", "https://a.example/b")).toBe(
      "[the vote](https://a.example/b)",
    );
    for (const url of ["javascript:alert(1)", "ipfs://x", "not a url"])
      expect(link("x", url)).toBe("x");
    expect(link("x", "https://a.example/) [y](https://e.vil")).toBe(
      "[x](https://a.example/%29%20%5By%5D%28https://e.vil)",
    );
  });

  it("writes a web address whole, and nothing else that looks like one", () => {
    expect(read(webLink("https://a.example/b/c.sol"))).toBe(
      "https://a.example/b/c.sol",
    );
    expect(read(webLink("https://a.example/<b>"))).not.toContain("<");
    expect(read(webLink("javascript://x"))).toBe("javascript:/x");
    expect(read(webLink("pkg@1.0.0/a.sol"))).toBe("pkg@1.0.0/a.sol");
  });

  it("says the address of a token that cannot be read", async () => {
    const failing = chain("USDC", async () => {
      throw new Error("reverted");
    });
    const token = tokenSymbol(usdc);
    expect(await read(phrase("Send $token", { token }), failing)).toBe(
      `Send ${usdc}`,
    );
  });

  it("is read at once when there is nothing to ask the chain", () => {
    expect(read("plain")).toBe("plain");
    expect(read(phrase("to $usdc on $on", { usdc, on: chainName(100) }))).toBe(
      `to ${usdc} on Gnosis`,
    );
  });

  it("does not wait over 3 seconds for a symbol, and keeps the rest", async () => {
    const started = Date.now();
    const stuck = chain("USDC", () => new Promise(() => {}));
    const sent = { amount: tokenAmount(usdc, 1n), token: tokenSymbol(usdc) };
    expect(await read(phrase("Send $amount, then $token", sent), stuck)).toBe(
      "Send tokens, then a token",
    );
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});
