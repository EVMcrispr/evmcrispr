import "../../setup";
import { beforeAll, describe, expect, it } from "bun:test";
import { BindingsSpace } from "@evmcrispr/sdk";
import { getPublicClient, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import { createInterpreter } from "@evmcrispr/test-utils/evml";
import { getContractAddress, type PublicClient } from "viem";
import { getForkBlockNumber } from "../../../../../scripts/anvil-config";

const FORK_BLOCK_NUMBER = await getForkBlockNumber();

// Init code that deploys the one-byte runtime `01`.
const INIT_CODE = "0x600160005360016000f3";

// Not `--using anvil`: here that node is also the chain the script runs on,
// so a deployment on the fork does move the account's real nonce.
const BACKENDS = [
  `--using revm --block-number ${FORK_BLOCK_NUMBER}`,
  `--using ethereumjs --block-number ${FORK_BLOCK_NUMBER}`,
];

for (const forkOpts of BACKENDS) {
  describe(`Sim > CREATE addresses across the fork boundary (${forkOpts})`, () => {
    let client: PublicClient;
    let first: string;
    let second: string;

    beforeAll(async () => {
      client = getPublicClient();
      const nonce = await client.getTransactionCount({
        address: TEST_ACCOUNT_ADDRESS,
      });
      first = getContractAddress({
        from: TEST_ACCOUNT_ADDRESS,
        nonce: BigInt(nonce),
      });
      second = getContractAddress({
        from: TEST_ACCOUNT_ADDRESS,
        nonce: BigInt(nonce + 1),
      });
    });

    it("a deployment rehearsed in the fork reserves no nonce outside it", async () => {
      const interpreter = createInterpreter(
        `load sim
load contracts
sim:fork ${forkOpts} (
  sim:set-balance @me 100e18
  contracts:deploy $c ${INIT_CODE}
)
contracts:deploy $c ${INIT_CODE}`,
        client,
      );
      await interpreter.interpret();
      expect(interpreter.getBinding("$c", BindingsSpace.USER)).toBe(first);
    });

    it("a deployment queued before the fork is not counted in it, and still is after it", async () => {
      const interpreter = createInterpreter(
        `load sim
load contracts
contracts:deploy $a ${INIT_CODE}
sim:fork ${forkOpts} (
  sim:set-balance @me 100e18
  contracts:deploy $b ${INIT_CODE}
  sim:expect @bool(@contracts:codeAt($b) == 0x01)
)
contracts:deploy $c ${INIT_CODE}`,
        client,
      );
      await interpreter.interpret();
      expect(interpreter.getBinding("$a", BindingsSpace.USER)).toBe(first);
      expect(interpreter.getBinding("$c", BindingsSpace.USER)).toBe(second);
    });
  });
}
