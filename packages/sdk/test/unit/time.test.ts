import { describe, expect, it } from "bun:test";
import { timeText } from "../../src/utils/time";

describe("timeText", () => {
  it("says a length of time in its two largest units", () => {
    expect(
      [0, 0.5, 45, 60, 330, 3600, 7530, 90_061, 604_800].map(timeText),
    ).toEqual([
      "0s",
      "0.5s",
      "45s",
      "1m",
      "5m 30s",
      "1h",
      "2h 5m",
      "1d 1h",
      "7d",
    ]);
  });
});
