import "../../setup";
import { describe, it } from "bun:test";
import { defineCommand, defineModule, defineRelay } from "@evmcrispr/sdk";
import { expect, getTransports } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { gnosis } from "viem/chains";

/** What modules are told a simulation can do. */
const CAPABILITIES = ["traces", "blocks", "openCalls"] as const;
const TARGET = "0x00000000000000000000000000000000000ca9ab";

let module_: string[] = [];
let relay: string[] = [];

const listed = async (
  supports: (capability: (typeof CAPABILITIES)[number]) => Promise<boolean>,
) => {
  const has: string[] = [];
  for (const capability of CAPABILITIES)
    if (await supports(capability)) has.push(capability);
  return has;
};

const ask = defineCommand<any>({
  name: "ask",
  description: "Ask the simulation what it supports.",
  args: [],
  async run(module) {
    const simulation = module.context.simulation!;
    module_ = await listed((capability) => simulation.supports(capability));
  },
});

class TestCapabilities extends defineModule({
  name: "testcapabilities",
  commands: { ask: { load: async () => ({ default: ask }) } } as any,
  relays: async () => [
    defineRelay({
      id: "test-capabilities",
      async compose(tx, ctx) {
        if (tx.to?.toLowerCase() === TARGET)
          relay = await listed((capability) => ctx.supports(capability));
        return undefined;
      },
    }),
  ],
}) {}
evml.use(TestCapabilities);

describe("Sim > what a simulation supports", () => {
  for (const [using, has] of [
    ["revm", ["traces", "blocks", "openCalls"]],
    ["ethereumjs", ["openCalls"]],
    ["rpc", []],
    ["anvil", ["traces", "blocks", "openCalls"]],
  ] as const)
    it(`tells a command and a relay the same (${using})`, async () => {
      module_ = relay = ["not asked"];
      const evm = new Interpreter(evml.registry, {
        account: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        transports: getTransports(),
      });
      evm.switchChainId(gnosis.id);
      await evm.interpret(`load sim
load testcapabilities
sim:fork --using ${using} (
  testcapabilities:ask
  send ${TARGET} --value 0
)`);
      expect(module_).to.deep.equal(has);
      expect(relay).to.deep.equal(has);
    }, 120_000);
});
