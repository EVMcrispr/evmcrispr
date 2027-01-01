import "../../setup";
import { expect, getPublicClient } from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";

const addr = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const slot =
  "0x0000000000000000000000000000000000000000000000000000000000000001";
const value =
  "0x00000000000000000000000000000000000000000000000000000000000000ff";

describeCommand("set-storage-at", {
  describeName: "Sim > commands > set-storage-at <address> <slot> <value>",
  module: "sim",
  preamble: "load sim",
  docCases: [
    {
      description: "Set a storage slot value in a fork",
      code: "sim:fork --using anvil (\n  sim:set-storage-at 0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6 0x0000000000000000000000000000000000000000000000000000000000000001 0x00000000000000000000000000000000000000000000000000000000000000ff\n)",
    },
  ],
  errorCases: [
    ...["0x", "oops", `0x01${"00".repeat(32)}`].map((data) => ({
      name: `rejects an invalid storage word ${data}`,
      script: `sim:fork --using ethereumjs (\n  sim:set-storage-at ${addr} ${slot} "${data}"\n)`,
      error: /storage value must be/,
    })),
    {
      name: "should fail when used outside a fork block",
      script: `sim:set-storage-at ${addr} ${slot} ${value}`,
      error: "set-storage-at can only be used inside a fork block",
    },
  ],
});

describeCommand("set-storage-at", {
  describeName: "Sim > commands > set-storage-at > action generation",
  cases: [
    {
      name: "left-pads short hex storage values before sending them to Anvil",
      script: `load sim\nsim:fork --using anvil (\n  sim:set-storage-at ${addr} ${slot} 0x0f\n)`,
      validate: async () => {
        const client = getPublicClient();
        const stored = await client.getStorageAt({ address: addr, slot });
        expect(stored).to.equal(`0x${"0".repeat(63)}f`);
      },
    },
    {
      name: "should set storage inside a fork block",
      script: `load sim\nsim:fork --using anvil (\n  sim:set-storage-at ${addr} ${slot} ${value}\n)`,
      validate: async () => {
        const client = getPublicClient();
        const storedValue = await client.getStorageAt({ address: addr, slot });
        expect(storedValue).to.equal(value);
      },
    },
  ],
});
