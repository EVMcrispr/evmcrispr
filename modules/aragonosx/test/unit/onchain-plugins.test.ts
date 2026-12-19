import { describe, expect, it } from "bun:test";
import {
  type AbiEvent,
  type Address,
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  type PublicClient,
  parseAbi,
  toHex,
} from "viem";
import type { OsxDeployment } from "../../src/addresses";
import { fetchDaoPluginsOnchain } from "../../src/onchain";

// A DAO's plugins, put together from what its setup processor logged: what
// is read when the chain has no subgraph.

const at = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const PSP = at(0x11);
const DAO = at(0xda0);
const [REPO, UNKNOWN_REPO] = [at(0xa1), at(0xa2)];
const [VOTING, ADMIN] = [at(0xb1), at(0xb2)];
const [OLD_HELPER, NEW_HELPER] = [at(0xc1), at(0xc2)];
const deployment = {
  pluginSetupProcessor: PSP,
  pluginSetupProcessorBlock: 100n,
  repos: { "token-voting": REPO.toUpperCase().replace("0X", "0x") },
} as unknown as OsxDeployment;

const events = parseAbi([
  "struct Tag { uint8 release; uint16 build; }",
  "struct Permission { uint8 operation; address where; address who; address condition; bytes32 permissionId; }",
  "struct Prepared { address[] helpers; Permission[] permissions; }",
  "struct Payload { address plugin; address[] currentHelpers; bytes data; }",
  "event InstallationPrepared(address indexed sender, address indexed dao, bytes32 preparedSetupId, address indexed pluginSetupRepo, Tag versionTag, bytes data, address plugin, Prepared preparedSetupData)",
  "event UpdatePrepared(address indexed sender, address indexed dao, bytes32 preparedSetupId, address indexed pluginSetupRepo, Tag versionTag, Payload setupPayload, Prepared preparedSetupData, bytes initData)",
  "event InstallationApplied(address indexed dao, address indexed plugin, bytes32 preparedSetupId, bytes32 appliedSetupId)",
  "event UpdateApplied(address indexed dao, address indexed plugin, bytes32 preparedSetupId, bytes32 appliedSetupId)",
  "event UninstallationApplied(address indexed dao, address indexed plugin, bytes32 preparedSetupId)",
]);
const id = (n: number) => toHex(n, { size: 32 });

interface Logged {
  name: string;
  args: Record<string, unknown>;
  block: bigint;
  index?: number;
  address?: Address;
}

/** A chain holding `logs`, which answers as a node does: one event and one
 *  range at a time. */
function chain(logs: Logged[], head = 1_000n) {
  const ranges: [bigint, bigint][] = [];
  const client = {
    getBlockNumber: async () => head,
    getLogs: async ({ event, args, fromBlock, toBlock, address }: any) => {
      if (event.name === "InstallationApplied")
        ranges.push([fromBlock, toBlock]);
      expect(address).toBe(PSP);
      expect(args).toEqual({ dao: DAO });
      return logs
        .filter(
          (l) =>
            l.name === event.name && l.block >= fromBlock && l.block <= toBlock,
        )
        .map((l) => {
          const item = events.find((e) => e.name === l.name) as AbiEvent;
          return {
            eventName: l.name,
            args: { dao: DAO, ...l.args },
            address: l.address ?? PSP,
            blockNumber: l.block,
            logIndex: l.index ?? 0,
            topics: encodeEventTopics({
              abi: [item],
              eventName: l.name,
              args: { sender: DAO, dao: DAO, ...l.args },
            } as any) as Hex[],
            data: encodeAbiParameters(
              item.inputs.filter((i) => !i.indexed),
              item.inputs
                .filter((i) => !i.indexed)
                .map((i) => l.args[i.name as string]) as any,
            ),
          };
        });
    },
  } as unknown as PublicClient;
  return { client, ranges };
}

const prepared = (
  setup: number,
  plugin: Address,
  repo: Address,
  build: number,
  helpers: Address[],
  block: bigint,
  index = 0,
): Logged => ({
  name: "InstallationPrepared",
  block,
  index,
  args: {
    preparedSetupId: id(setup),
    pluginSetupRepo: repo,
    versionTag: { release: 1, build },
    data: "0x",
    plugin,
    preparedSetupData: { helpers, permissions: [] },
  },
});
const applied = (
  name: string,
  setup: number,
  plugin: Address,
  block: bigint,
  index = 0,
  address?: Address,
): Logged => ({
  name,
  block,
  index,
  address,
  args: {
    plugin,
    preparedSetupId: id(setup),
    appliedSetupId: id(setup + 100),
  },
});
const read = (logs: Logged[]) =>
  fetchDaoPluginsOnchain(chain(logs).client, deployment, DAO);

describe("AragonOSx > plugins read from the chain", () => {
  it("is what was prepared, once it is applied", async () => {
    const preparation = prepared(1, VOTING, REPO, 3, [OLD_HELPER], 200n);
    expect(await read([preparation])).toEqual([]);
    expect(
      await read([
        preparation,
        applied("InstallationApplied", 1, VOTING, 200n, 1),
      ]),
    ).toMatchObject([
      {
        address: expect.stringMatching(new RegExp(VOTING, "i")),
        repoSubdomain: "token-voting",
        versionTag: { release: 1, build: 3 },
        helpers: [expect.stringMatching(new RegExp(OLD_HELPER, "i"))],
      },
    ]);
  });

  it("takes the version and the helpers an update brought", async () => {
    const [plugin, ...more] = await read([
      prepared(1, VOTING, REPO, 1, [OLD_HELPER], 200n),
      applied("InstallationApplied", 1, VOTING, 201n),
      {
        name: "UpdatePrepared",
        block: 300n,
        args: {
          preparedSetupId: id(2),
          pluginSetupRepo: REPO,
          versionTag: { release: 1, build: 2 },
          setupPayload: {
            plugin: VOTING,
            currentHelpers: [OLD_HELPER],
            data: "0x",
          },
          preparedSetupData: { helpers: [NEW_HELPER], permissions: [] },
          initData: "0x",
        },
      },
      applied("UpdateApplied", 2, VOTING, 301n),
    ]);
    expect(more).toEqual([]);
    expect(plugin.versionTag).toEqual({ release: 1, build: 2 });
    expect(plugin.helpers.map((h) => h.toLowerCase())).toEqual([NEW_HELPER]);
  });

  it("leaves out what was uninstalled, in the order things happened", async () => {
    const installed = applied("InstallationApplied", 1, VOTING, 400n, 2);
    const uninstalled = (block: bigint, index: number) =>
      applied("UninstallationApplied", 3, VOTING, block, index);
    expect(await read([installed, uninstalled(400n, 3)])).toEqual([]);
    expect(await read([installed, uninstalled(401n, 0)])).toEqual([]);
    // Removed first and installed after, in one block and across two.
    expect(await read([installed, uninstalled(400n, 1)])).toHaveLength(1);
    expect(await read([installed, uninstalled(399n, 9)])).toHaveLength(1);
  });

  it("keeps a plugin of an unknown repo, or of no known preparation", async () => {
    const [unknown, bare] = await read([
      prepared(1, VOTING, UNKNOWN_REPO, 1, [], 200n),
      applied("InstallationApplied", 1, VOTING, 201n),
      applied("InstallationApplied", 9, ADMIN, 202n),
    ]);
    expect(unknown.repoSubdomain).toBeUndefined();
    expect(unknown.repoAddress?.toLowerCase()).toBe(UNKNOWN_REPO);
    expect(bare.address.toLowerCase()).toBe(ADMIN);
    expect(bare.repoAddress).toBeUndefined();
    expect(bare.helpers).toEqual([]);
  });

  it("takes no event of another contract, should the node return one", async () => {
    expect(
      await read([applied("InstallationApplied", 1, VOTING, 200n, 0, ADMIN)]),
    ).toEqual([]);
  });

  it("reads the head block when that is all there is to read", async () => {
    const { client } = chain(
      [applied("InstallationApplied", 1, VOTING, 100n)],
      100n,
    );
    expect(await fetchDaoPluginsOnchain(client, deployment, DAO)).toHaveLength(
      1,
    );
  });

  it("reads every block since the processor's, in ranges nodes accept", async () => {
    const { client, ranges } = chain(
      [applied("InstallationApplied", 1, VOTING, 12_000_100n)],
      12_000_100n,
    );
    expect(await fetchDaoPluginsOnchain(client, deployment, DAO)).toHaveLength(
      1,
    );
    expect(ranges[0][0]).toBe(100n);
    expect(ranges.at(-1)?.[1]).toBe(12_000_100n);
    for (const [i, [from, to]] of ranges.entries()) {
      expect(to - from).toBeLessThan(5_000_000n);
      if (i > 0) expect(from).toBe(ranges[i - 1][1] + 1n);
    }
  });
});
