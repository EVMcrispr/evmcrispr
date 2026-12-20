import { describe, expect, it } from "bun:test";
import { outsideText } from "../../src/utils/format";

describe("outsideText", () => {
  it("keeps the symbols tokens really have", () => {
    for (const symbol of [
      "USDC",
      "USDC.e",
      "USD₮0",
      "PT-sUSDE-27NOV2025",
      "UNI-V2",
      "stETH/ETH",
      "$GIV",
      "cbETH_old",
    ])
      expect(outsideText(symbol)).toBe(symbol);
  });

  it("leaves nothing that makes a link, code or a new line", () => {
    expect(outsideText("[Claim](https://evil.example)")).toBe(
      "Claim(https:/evil.example)",
    );
    expect(outsideText("USDC https://evil.example")).toBe(
      "USDC https:/evil.example",
    );
    expect(outsideText("USDC\n\n**Safe** `x`")).toBe("USDC Safe x");
  });

  it("drops invisible and direction-changing characters", () => {
    expect(outsideText("US\u202eDC\u200b\u0000")).toBe("USDC");
  });

  it("leaves no URL written with an entity either", () => {
    expect(outsideText("https&#58;//evil.example")).not.toContain("&#");
  });

  it("cuts a text that goes on and on", () => {
    expect(outsideText("A".repeat(500), 32)).toBe(`${"A".repeat(32)}…`);
  });
});
