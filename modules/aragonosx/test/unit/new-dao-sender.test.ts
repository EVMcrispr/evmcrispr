import { expect, it } from "bun:test";
import { NodeType } from "@evmcrispr/sdk";
import newDao from "../../src/commands/new-dao";

// The DAO is created by whoever sends the transaction: a Safe, inside a
// Safe's block, not the wallet that signs for it.

const SAFE = "0x00000000000000000000000000000000000000aa";
const WALLET = "0x00000000000000000000000000000000000000bb";
const DAO = "0x00000000000000000000000000000000000000cc";
const REPO = "0x00000000000000000000000000000000000000dd";

it("predicts the DAO as the account that creates it", async () => {
  const simulated: unknown[] = [];
  const module = {
    types: {},
    getChainId: async () => 1,
    getConfigBinding: () => undefined,
    getSender: async () => SAFE,
    getConnectedAccount: async () => WALLET,
    getClient: async () => ({
      readContract: async ({ functionName }: { functionName: string }) =>
        functionName === "latestRelease"
          ? 1
          : {
              tag: { release: 1, build: 1 },
              pluginSetup: REPO,
              buildMetadata: "0x",
            },
      simulateContract: async ({ account }: { account: string }) => {
        simulated.push(account);
        return { result: [DAO, []] };
      },
    }),
    setVariable: () => {},
    setCachedDao: () => {},
  };
  const report = { task: () => ({ send: async () => [] }) };
  await newDao.run(
    module as never,
    {
      name: "new-dao",
      args: [
        { type: NodeType.VariableIdentifier, value: "$dao" },
        { type: NodeType.Bareword, value: REPO },
      ],
      opts: [],
    } as never,
    {
      interpretNode: async (node: { value: string }) => node.value,
      report,
    } as never,
  );
  expect(simulated).toEqual([SAFE]);
});
