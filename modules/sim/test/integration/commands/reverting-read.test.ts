import "../../setup";
import { describe, it, spyOn } from "bun:test";
import { defineCommand, defineModule } from "@evmcrispr/sdk";
import { expect, getTransports } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { encodeFunctionData, erc20Abi } from "viem";
import { gnosis } from "viem/chains";

const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";
const NOBODY = "0x00000000000000000000000000000000000ca9ac";

let failures = 0;

// Sends more than it has: the token reverts.
const read = defineCommand<any>({
  name: "read",
  description: "Read what reverts.",
  args: [],
  async run(module) {
    const client = await module.getClient();
    await client
      .call({
        account: NOBODY,
        to: WXDAI,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [NOBODY, 1n],
        }),
      })
      .catch(() => failures++);
  },
});

class TestReverts extends defineModule({
  name: "testreverts",
  commands: { read: { load: async () => ({ default: read }) } } as any,
}) {}
evml.use(TestReverts);

describe("Sim > a read that reverts", () => {
  // viem waits 150, 300 and 600 ms between its tries.
  const waits = async (run: () => Promise<unknown>) => {
    failures = 0;
    const timers = spyOn(globalThis, "setTimeout");
    try {
      await run();
      return timers.mock.calls.map(([, ms]) => ms);
    } finally {
      timers.mockRestore();
    }
  };
  const options = {
    account: NOBODY,
    chainId: gnosis.id,
    transports: getTransports(),
  } as const;

  for (const using of ["revm", "ethereumjs", "rpc"] as const) {
    it(`is not tried again in a sim:fork (${using})`, async () => {
      const evm = new Interpreter(evml.registry, options);
      evm.switchChainId(gnosis.id);
      const waited = await waits(() =>
        evm.interpret(`load sim
load testreverts
sim:fork --using ${using} (
  testreverts:read
)`),
      );
      expect(failures).to.equal(1);
      expect(waited).not.to.include(600);
    }, 120_000);

    // Here the first read goes through the client that starts the fork.
    it(`is not tried again in a simulated script (${using})`, async () => {
      const waited = await waits(() =>
        evml
          .with(options)
          .script("load testreverts\ntestreverts:read\ntestreverts:read")
          .simulate({ using }),
      );
      expect(failures).to.equal(2);
      expect(waited).not.to.include(600);
    }, 120_000);
  }
});
