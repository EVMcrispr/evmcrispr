import "../../setup";
import { it } from "bun:test";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import type Sim from "../../../src";
import { buildWaitActions } from "../../../src/lib/wait";

it("a zero wait never advances a fork or requests a negative block count", () => {
  for (const mode of ["tenderly", "anvil", "ethereumjs"])
    expect(buildWaitActions({ mode } as Sim, 0n)).to.deep.equal([]);
});

describeCommand("fork", {
  describeName: "Sim > commands > fork > wait time advancement",
  module: "sim",
  docCases: [
    {
      description: "Advance time by 1 hour inside a fork",
      code: `sim:fork --using anvil (\n  wait 3600\n)`,
      preamble: "load sim",
    },
  ],
  cases: [
    {
      name: "advances a fractional wait to the next whole second",
      script: "load sim\nsim:fork --using anvil (\n  wait 12.25\n)",
      validate: async () => {
        const client = getPublicClient();
        const latest = await client.getBlock();
        const prev = await client.getBlock({ blockNumber: latest.number - 1n });
        expect(
          Number(latest.timestamp - prev.timestamp),
        ).to.be.greaterThanOrEqual(13);
      },
    },
    {
      name: "should warp fork time on a wait terminal action",
      script: "load sim\nsim:fork --using anvil (\n  wait 3600\n)",
      validate: async () => {
        const client = getPublicClient();
        const latest = await client.getBlock();
        const prev = await client.getBlock({
          blockNumber: latest.number - 1n,
        });
        const timeDiff = latest.timestamp - prev.timestamp;
        expect(Number(timeDiff)).to.be.greaterThanOrEqual(3600);
      },
    },
  ],
});
