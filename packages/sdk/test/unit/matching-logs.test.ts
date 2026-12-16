import { describe, expect, it } from "bun:test";
import type { Hex } from "viem";
import { matchingLogs } from "../../src/utils/logs";

const SAFE = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const EXECUTED = `0x${"aa".repeat(32)}` as Hex;
const DEPOSIT = `0x${"bb".repeat(32)}` as Hex;
const HASH = `0x${"cc".repeat(32)}` as Hex;

const log = (address: string, ...topics: Hex[]) => ({ address, topics });

describe("matchingLogs", () => {
  // What a node that ignores the filters returns.
  const returned = [
    log(SAFE, EXECUTED, HASH),
    log(OTHER, EXECUTED, HASH),
    log(SAFE, DEPOSIT),
  ];

  it("keeps the logs of the contract searched, in any letter case", () => {
    expect(
      matchingLogs(returned, { address: SAFE.toUpperCase() as Hex }),
    ).toEqual([returned[0], returned[2]]);
  });

  it("keeps the logs whose topics match, a null matching any", () => {
    expect(matchingLogs(returned, { topics: [EXECUTED, HASH] })).toEqual([
      returned[0],
      returned[1],
    ]);
    expect(
      matchingLogs(returned, { address: SAFE, topics: [null, HASH] }),
    ).toEqual([returned[0]]);
  });

  it("takes several addresses and several values for a topic", () => {
    expect(
      matchingLogs(returned, {
        address: [SAFE, OTHER],
        topics: [[EXECUTED, DEPOSIT]],
      }),
    ).toHaveLength(3);
  });

  it("drops a log with fewer topics than the search asks", () => {
    expect(matchingLogs(returned, { topics: [DEPOSIT, HASH] })).toEqual([]);
  });
});
