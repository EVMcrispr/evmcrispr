import "../setup";
import { expect, it } from "bun:test";
import type { Module } from "@evmcrispr/sdk";
import claim from "../../src/commands/claim";

const SAFE = "0x3333333333333333333333333333333333333333";

it("claims for the account the calls are made from, a Safe's in its block", async () => {
  const asked: unknown[] = [];
  const module = {
    getChainId: async () => 10,
    getSender: async () => SAFE,
    getConnectedAccount: async () => {
      throw new Error("asked for the wallet");
    },
    getClient: async () => ({
      readContract: async ({ args }: { args: unknown[] }) => {
        asked.push(...args);
        return 0n;
      },
    }),
  } as unknown as Module;
  const running = {
    actionCallback: async () => {},
    report: { task: () => ({ send: () => undefined }) },
  };

  await claim.run(
    module as never,
    { args: [], opts: [] } as never,
    running as never,
  );

  expect(new Set(asked)).toEqual(new Set([SAFE]));
});
