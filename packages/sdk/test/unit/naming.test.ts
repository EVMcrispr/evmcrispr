import { describe, expect, it } from "bun:test";
import { Num } from "../../src/utils/Num";
import { functionName, readWords, words } from "../../src/utils/words";

const read = (text: Parameters<typeof readWords>[0], module = {}) =>
  readWords(text, module as any);

describe("the values of a text", () => {
  it("writes what is known, and the stand-in for what only the chain knows", () => {
    expect(read(words.or("vitalik.eth", "an account"))).toBe("vitalik.eth");
    expect(read(words.or(12n, "a number"))).toBe("12");
    expect(read(words.or(Num(3), "a number"))).toBe("3");
    expect(read(words.or({ abiType: { type: "address" } }, "an account"))).toBe(
      "an account",
    );
    expect(read(words.or("[x](https://evil.example)", "a name"))).not.toContain(
      "](",
    );
  });

  it("takes a function's name from its signature", () => {
    expect(functionName("transfer(address,uint256)(bool)")).toBe("transfer");
    expect(functionName("function mint(uint256 amount)")).toBe("mint");
  });

  it("reads an amount given as a script number", async () => {
    const module = {
      getChain: async () => ({
        nativeCurrency: { symbol: "xDAI", decimals: 18 },
      }),
    };
    const native = "0x0000000000000000000000000000000000000000";
    expect(
      await read(
        words.amount(native, Num.fromBigInt(15n * 10n ** 17n)),
        module,
      ),
    ).toBe("1.5 xDAI");
    expect(await read(words.amount({}, 1n), module)).toBe("tokens");
  });
});
