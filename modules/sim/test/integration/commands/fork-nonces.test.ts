import "../../setup";
import { beforeAll, describe, expect, it } from "bun:test";
import { BindingsSpace } from "@evmcrispr/sdk";
import { CORE_ADDRESS } from "@evmcrispr/sdk/onchain";
import { getPublicClient, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import { createInterpreter } from "@evmcrispr/test-utils/evml";
import { installAssertionsCore } from "@evmcrispr/test-utils/onchain";
import { getContractAddress, type PublicClient } from "viem";
import { getForkBlockNumber } from "../../../../../scripts/anvil-config";

const FORK_BLOCK_NUMBER = await getForkBlockNumber();

// Init code that deploys the one-byte runtime `01`.
const INIT_CODE = "0x600160005360016000f3";

// Not `--using anvil`: here that node is also the chain the script runs on,
// so a deployment on the fork does move the account's real nonce.
const BACKENDS = ["--using revm", "--using ethereumjs", "--using rpc"];

for (const engine of BACKENDS) {
  const forkOpts = `${engine} --block-number ${FORK_BLOCK_NUMBER}`;
  describe(`Sim > CREATE addresses across the fork boundary (${forkOpts})`, () => {
    let client: PublicClient;
    let first: string;
    let second: string;
    let forkFirst: string;
    let third: string;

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
      // Another test can mine on the node after the pinned fork block.
      const pinned = await client.getTransactionCount({
        address: TEST_ACCOUNT_ADDRESS,
        blockNumber: BigInt(FORK_BLOCK_NUMBER),
      });
      forkFirst = getContractAddress({
        from: TEST_ACCOUNT_ADDRESS,
        nonce: BigInt(pinned),
      });
      third = getContractAddress({
        from: TEST_ACCOUNT_ADDRESS,
        nonce: BigInt(nonce + 2),
      });
      await client.request({
        method: "anvil_setBalance" as never,
        params: [TEST_ACCOUNT_ADDRESS, "0xde0b6b3a7640000"] as never,
      });
    });

    it("@block follows the fork across waits and retains the previous timestamp", async () => {
      await createInterpreter(
        `load sim
sim:fork ${forkOpts} (
  set [$pin $start] @block()
  sim:expect @bool($pin == ${FORK_BLOCK_NUMBER})
  wait 1h
  set [$height $time] @block()
  sim:expect @bool($height == @num($pin + 1))
  sim:expect @bool($time == @num($start + 3600))
  wait 0.1
  set [$next $end] @block()
  sim:expect @bool($end == @num($time + 1))
  set [$previous $then] @block($height)
  sim:expect @bool($then == $time)
)`,
        client,
      ).interpret();
    });

    it("estimates on fork-only code without consuming the next deployment nonce", async () => {
      const interpreter = createInterpreter(
        `load sim
load contracts
sim:fork ${forkOpts} (
  sim:set-balance @me 100e18
  set $target 0x00000000000000000000000000000000000a5101
  sim:set-code $target 0x600760005500
  set $gas @gas.estimate($target "write()")
  sim:expect @bool($gas > 40000)
  sim:expect @bool(@contracts:next(@me) == ${forkFirst})
  exec $target "write()" --gas $gas
  sim:expect @bool(@gas.estimate($target "write()") < 30000)
)`,
        client,
      );
      await interpreter.interpret();
    });

    it("a standalone live assertion leaves the deployment nonce alone", async () => {
      await installAssertionsCore(client);
      const interpreter = createInterpreter(
        `load sim
load contracts
sim:fork ${forkOpts} (
  sim:set-balance @me 100e18
  assert [@balance!(XDAI @me) >= 1]
  sim:expect @bool(@contracts:next(@me) == ${forkFirst})
)`,
        client,
      );
      await interpreter.interpret();
    });

    it("reports the standalone check's own reason when it fails", async () => {
      await installAssertionsCore(client);
      const interpreter = createInterpreter(
        `load sim
sim:fork ${forkOpts} (
  sim:set-balance @me 100e18
  assert [@balance!(XDAI @me) >= 1e30] --because "the payment takes that much XDAI"
)`,
        client,
      );
      await expect(interpreter.interpret()).rejects.toThrow(
        "the payment takes that much XDAI",
      );
    });

    it("a missing assertions core cannot silently pass a false check", async () => {
      const interpreter = createInterpreter(
        `load sim
sim:fork ${forkOpts} (
  sim:set-code ${CORE_ADDRESS} 0x
  assert [@balance!(XDAI @me) >= 1e30]
)`,
        client,
      );
      await expect(interpreter.interpret()).rejects.toThrow(
        /core.*not deployed/i,
      );
    });

    it("a missing assertions core also stops a batch before its calls", async () => {
      const interpreter = createInterpreter(
        `load sim
sim:fork ${forkOpts} (
  sim:set-code ${CORE_ADDRESS} 0x
  batch (
    assert [@balance!(XDAI @me) >= 1e30]
  )
)`,
        client,
      );
      await expect(interpreter.interpret()).rejects.toThrow(
        /core.*not deployed/i,
      );
    });

    it("a deployment rehearsed in the fork reserves no nonce outside it", async () => {
      const interpreter = createInterpreter(
        `load sim
load contracts
sim:fork ${forkOpts} (
  sim:set-balance @me 100e18
  contracts:deploy ${INIT_CODE} => [$c]
)
contracts:deploy ${INIT_CODE} => [$c]`,
        client,
      );
      await interpreter.interpret();
      expect(interpreter.getBinding("$c", BindingsSpace.USER)).toBe(first);
    });

    it("a fork starts after the sends prepared before it, and keeps its own", async () => {
      const interpreter = createInterpreter(
        `load sim
load contracts
send @me --value 1
sim:fork ${engine} (
  sim:expect @bool(@contracts:next(@me) == ${second})
  send @me --value 1
  contracts:deploy ${INIT_CODE} => [$b]
  sim:expect @bool($b == ${third})
  sim:expect @bool(@contracts:codeAt($b) == 0x01)
)
contracts:deploy ${INIT_CODE} => [$c]`,
        client,
      );
      await interpreter.interpret();
      expect(interpreter.getBinding("$c", BindingsSpace.USER)).toBe(second);
    });

    it("a deployment before the fork is in it, and one inside it is not after it", async () => {
      const interpreter = createInterpreter(
        `load sim
load contracts
contracts:deploy ${INIT_CODE} => [$a]
sim:fork ${engine} (
  sim:expect @bool(@contracts:codeAt($a) == 0x01)
  contracts:deploy ${INIT_CODE} => [$b]
  sim:expect @bool($b == ${second})
)
contracts:deploy ${INIT_CODE} => [$c]`,
        client,
      );
      await interpreter.interpret();
      expect(interpreter.getBinding("$a", BindingsSpace.USER)).toBe(first);
      expect(interpreter.getBinding("$c", BindingsSpace.USER)).toBe(second);
    });

    it("refuses a block from before what it has to start with", async () => {
      await expect(
        createInterpreter(
          `load sim
send @me --value 1
sim:fork ${forkOpts} (
  wait 1
)`,
          client,
        ).interpret(),
      ).rejects.toThrow("has to inherit");
    });
  });
}
