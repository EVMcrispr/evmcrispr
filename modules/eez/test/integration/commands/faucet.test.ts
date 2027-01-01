import "../../setup";
import { afterAll, beforeAll } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import { keccak256, stringToHex, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { eezForks, type Fork, fund, L1_ID, readTestnets } from "../../forks";

/** A recipient nobody has funded: its balance starts at zero. */
const recipient: `0x${string}` = `0x${toHex(0xe2e3007n, { size: 20 }).slice(2)}`;

/** A test key, funded on the fork of Chiado the faucet sends on: the
 *  testnet has no pre-funded key. */
const FUNDED_KEY = keccak256(stringToHex("evmcrispr-eez-fork-faucet"));

// The faucet sends with its own key: it runs on the local fork of Chiado,
// never on the testnet.
let l1Fork: Fork;
beforeAll(async () => {
  l1Fork = (await eezForks()).l1;
  await fund(l1Fork, privateKeyToAccount(FUNDED_KEY).address);
  process.env[`EVMCRISPR_RPC_URL_${L1_ID}`] = l1Fork.url;
}, 120_000);
afterAll(() => readTestnets());

describeCommand("faucet", {
  module: "eez",
  preamble: `load eez\nset $eez:faucetKey ${FUNDED_KEY}`,
  chainId: L1_ID,
  // It sends with its own key, and only in a live run.
  onAction: async () => ({ status: "success" }),
  cases: [
    {
      name: "funds a fresh account from the key in $eez:faucetKey",
      script: `eez:faucet ${recipient} --amount 1e12`,
      timeout: 120_000,
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(0);
        const balance = await l1Fork.client.getBalance({
          address: recipient,
        });
        expect(balance).to.equal(10n ** 12n);
      },
    },
  ],
  docCases: [
    {
      description:
        "Top up the connected wallet from the key set in $eez:faucetKey",
      code: "eez:faucet @me --amount 1e12",
      preamble: `load eez\nset $eez:faucetKey ${FUNDED_KEY}`,
      timeout: 120_000,
    },
  ],
});

describeCommand("faucet", {
  module: "eez",
  preamble: "load eez",
  describeName: "Eez > commands > faucet (no faucet key)",
  errorCases: [
    {
      name: "explains that a chain without a known key has no faucet",
      script: `eez:faucet ${recipient}`,
      error: "has no faucet",
    },
  ],
});
