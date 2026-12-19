import { expect, it } from "bun:test";
import { type PublicClient, parseAbiItem } from "viem";
import { fetchEventLogs } from "../../src/utils/eventLogs";

const address = "0x00000000000000000000000000000000000000aa";
const events = [parseAbiItem("event Moved(uint256 n)")];

/** A node that returns at most `cap` blocks at a time, with a log in each
 *  of `blocks`. */
function node(cap: bigint, blocks: bigint[], error = new Error("too wide")) {
  const asked: [bigint, bigint][] = [];
  const client = {
    getLogs: async ({
      fromBlock,
      toBlock,
    }: {
      fromBlock: bigint;
      toBlock: bigint;
    }) => {
      asked.push([fromBlock, toBlock]);
      if (toBlock - fromBlock + 1n > cap) throw error;
      return blocks
        .filter((b) => b >= fromBlock && b <= toBlock)
        .map((blockNumber) => ({
          address,
          topics: [],
          blockNumber,
          logIndex: 0,
        }));
    },
  } as unknown as PublicClient;
  return { client, asked };
}
const search = { address, events, fromBlock: 1n, toBlock: 120_000n } as const;

it("asks for fewer blocks until the RPC agrees, and misses none", async () => {
  const blocks = [1n, 10_000n, 10_001n, 119_999n, 120_000n];
  const { client } = node(10_000n, blocks);
  const logs = await fetchEventLogs(client, search);
  expect(logs.map((l) => l.blockNumber)).toEqual(blocks);
});

it("says so when that would take too many requests", async () => {
  const { client, asked } = node(1_000n, []);
  await expect(
    fetchEventLogs(client, { ...search, maxRanges: 100 }),
  ).rejects.toThrow("use an RPC that allows wider searches");
  expect(asked.length).toBeLessThan(10);
});

it("fails with the RPC's own error when no range is small enough", async () => {
  const { client } = node(1n, []);
  await expect(fetchEventLogs(client, search)).rejects.toThrow("too wide");
});

it("does not retry a connection that is not there", async () => {
  const error = Object.assign(new Error("no"), { name: "HttpRequestError" });
  const { client, asked } = node(0n, [], error);
  await expect(fetchEventLogs(client, search)).rejects.toThrow("no");
  expect(asked).toHaveLength(1);
});

it("does not take a rate limit for a range that is too wide", async () => {
  const limited = Object.assign(new Error("RPC Request failed."), {
    name: "RpcRequestError",
    code: 429,
    details: "slow down",
  });
  const { client, asked } = node(0n, [], limited);
  await expect(
    fetchEventLogs(client, { ...search, maxRanges: 1 }),
  ).rejects.toThrow("RPC Request failed.");
  expect(asked).toHaveLength(1);
});

it("asks once for a range that cannot be made smaller", async () => {
  const { client, asked } = node(10n, []);
  await expect(
    fetchEventLogs(client, { ...search, toBlock: 500n }),
  ).rejects.toThrow("too wide");
  expect(asked).toHaveLength(1);
});
