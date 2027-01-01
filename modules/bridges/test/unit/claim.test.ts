import { expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import {
  defineModule,
  type ModuleContext,
  type SimulatedTransfer,
  type SimulationSession,
} from "@evmcrispr/sdk";
import { base, mainnet } from "viem/chains";
import Bridges from "../../src";

it("collects a simulated claim when preparing calls without a sender callback", async () => {
  const account = "0x1111111111111111111111111111111111111111";
  const hash = `0x${"12".repeat(32)}`;
  const modes: boolean[] = [];
  class Sim extends defineModule({ name: "sim", commands: {}, helpers: {} }) {
    constructor(context: ModuleContext) {
      super(context);
      context.simulation = {
        mode: "revm",
        transferOf: (): SimulatedTransfer => ({
          handlerId: "native",
          srcChainId: base.id,
          dstChainId: mainnet.id,
          state: "claimable",
          async claim(_report, { collected }) {
            modes.push(collected);
            return [{ to: account, data: "0x12" }];
          },
        }),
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
