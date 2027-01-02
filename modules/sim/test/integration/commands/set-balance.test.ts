import "../../setup";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";

const addr = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";

describeCommand("set-balance", {
  describeName: "Sim > commands > set-balance <address> <amount>",
  module: "sim",
  preamble: "load sim",
  docCases: [
    {
      description: "Fund the connected wallet with 100 ETH",
      code: `sim:fork --using anvil (\n  sim:set-balance @me 100e18\n)`,
    },
  ],
  errorCases: [
    ...["-1", String(1n << 256n)].map((amount) => ({
      name: `rejects a balance outside uint256 (${amount})`,
      script: `sim:fork --using ethereumjs (\n  sim:set-balance ${addr} ${amount}\n)`,
      error: /does not fit uint256/,
    })),
    {
      name: "should fail when used outside a fork block",
      script: `sim:set-balance ${addr} 100e18`,
      error: "set-balance can only be used inside a fork block",
    },
  ],
});

describeCommand("set-balance", {
  describeName: "Sim > commands > set-balance > action generation",
  cases: [
    {
      name: "should generate correct RPC action inside a fork block",
      script: `load sim\nsim:fork --using anvil (\n  sim:set-balance ${addr} 100e18\n)`,
      validate: async () => {
        const client = getPublicClient();
        const balance = await client.getBalance({ address: addr });
        expect(Number(balance)).to.be.greaterThan(0);
      },
    },
  ],
});
