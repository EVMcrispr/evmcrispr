import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import {
  defineModule,
  type ModuleContext,
  type ReceiptLog,
  type SimulatedTransfer,
  type SimulationSession,
} from "@evmcrispr/sdk";
import { base, mainnet } from "viem/chains";
import Bridges from "../../src";

it("collects a simulated claim when preparing calls without a sender callback", async () => {
  const account = "0x1111111111111111111111111111111111111111";
  const hash = `0x${"12".repeat(32)}` as const;
  const withdrawal: ReceiptLog = {
    address: "0x4200000000000000000000000000000000000016",
    topics: [
      "0x02a52367d10742d8032712c1bb8e0144ff1ec5ffda1ed7d70bb05a2744955054",
    ],
    data: "0x",
  };
  const modes: boolean[] = [];
  class Sim extends defineModule({ name: "sim", commands: {}, helpers: {} }) {
    constructor(context: ModuleContext) {
      super(context);
      context.simulation = {
        mode: "revm",
        transfers: (): SimulatedTransfer[] => [
          {
            txHash: hash,
            log: withdrawal,
            txLogs: [withdrawal],
            async advance() {},
            handlerId: "native",
            srcChainId: base.id,
            dstChainId: mainnet.id,
            state: "claimable",
            async claim(_report, { collected }) {
              modes.push(collected);
              return [{ to: account, data: "0x12" }];
            },
          },
        ],
      } as Partial<SimulationSession> as SimulationSession;
    }
  }
  const tag = createEvml().use(Bridges).use(Sim);
  const evm = new Interpreter(tag.registry, { account, chainId: mainnet.id });
  const actions = await evm.interpret(`load sim
load bridges
bridges:claim ${hash}`);
  expect(actions).toMatchObject([{ to: account, data: "0x12" }]);
  expect(modes).toEqual([true]);
});
