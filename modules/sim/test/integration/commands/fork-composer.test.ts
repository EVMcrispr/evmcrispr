import "../../setup";
import { afterAll, beforeEach, describe, it } from "bun:test";
import {
  expect,
  getPublicClient,
  getTransports,
  resetAnvil,
} from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { toHex } from "viem";
import { gnosis } from "viem/chains";
import TestBridge from "../../fixtures/test-bridge";
import TestComposer, {
  BLOCK_GATED,
  BLOCK_GATED_BYTECODE,
  FAR_CHAIN,
  MARK,
  MARKED,
  OPERATOR,
} from "../../fixtures/test-composer";

evml.use(TestBridge, TestComposer);

const SENDER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

function createRunner() {
  const evm = new Interpreter(evml.registry, {
    account: SENDER,
    transports: getTransports(),
  });
  evm.switchChainId(gnosis.id);
  return evm;
}

describe("Sim > commands > fork > composers", () => {
  beforeEach(async () => {
    await resetAnvil();
  });
  afterAll(async () => {
    await resetAnvil();
  });

  it("lets a loaded module prepare a transaction in its block and on another fork", async () => {
    await createRunner().interpret(`load sim
load testbridge
load testcomposer
sim:fork --using anvil (
  sim:set-code ${BLOCK_GATED} ${BLOCK_GATED_BYTECODE}
  exec ${BLOCK_GATED} ping()
  testbridge:assert-balance ${MARKED} 0
  switch ${FAR_CHAIN} (
    testbridge:assert-balance ${MARKED} ${MARK}
  )
)`);
  }, 240_000);

  it("fits the block the node mines next, not the one it forked", async () => {
    // A reset moves the fork, but Anvil goes on mining with the limit it
    // had: here one below the forked block's.
    const client = getPublicClient();
    const setLimit = (gas: bigint) =>
      client.request({
        method: "evm_setBlockGasLimit",
        params: [toHex(gas)],
      } as never);
    const { gasLimit } = await client.getBlock({ blockTag: "pending" });
    await setLimit(gasLimit - 1_000_000n);
    try {
      await createRunner().interpret(`load sim
load testcomposer
sim:fork --using anvil (
  sim:set-code ${BLOCK_GATED} ${BLOCK_GATED_BYTECODE}
  exec ${BLOCK_GATED} ping()
)`);
    } finally {
      await setLimit(gasLimit);
    }
  }, 240_000);

  it("fails the gated call when no composer prepares it", async () => {
    const failure = await createRunner()
      .interpret(`load sim
sim:fork --using anvil (
  sim:set-code ${BLOCK_GATED} ${BLOCK_GATED_BYTECODE}
  exec ${BLOCK_GATED} ping()
)`)
      .then(
        () => undefined,
        (err: Error) => err,
      );
    expect(failure?.message).to.include("Transaction failed");
  }, 240_000);

  it("says a fork that keeps no blocks of its own cannot compose", async () => {
    const failure = await createRunner()
      .interpret(`load sim
load testcomposer
sim:fork --using ethereumjs (
  sim:set-code ${BLOCK_GATED} ${BLOCK_GATED_BYTECODE}
  exec ${BLOCK_GATED} ping()
)`)
      .then(
        () => undefined,
        (err: Error) => err,
      );
    expect(failure?.message).to.include("use --using anvil or --using hardhat");
  }, 240_000);

  it("sends a composed transaction with its own gas and fees", async () => {
    // Enough for the 200k gas it asks for at 100 gwei, and far from enough
    // for a share of the block: only the real transaction has to be paid.
    await createRunner().interpret(`load sim
load testcomposer
sim:fork --using anvil (
  sim:set-code ${BLOCK_GATED} ${BLOCK_GATED_BYTECODE}
  sim:set-balance @me 3e16
  exec ${BLOCK_GATED} ping() --gas 200000 --max-fee-per-gas 1e11 --max-priority-fee-per-gas 1e8
)`);
    const { transactions } = await getPublicClient().getBlock({
      includeTransactions: true,
    });
    const sent = transactions.find(
      (tx) => tx.from.toLowerCase() === SENDER.toLowerCase(),
    );
    expect(sent?.gas).to.equal(200_000n);
    expect(sent?.maxFeePerGas).to.equal(10n ** 11n);
    expect(sent?.maxPriorityFeePerGas).to.equal(10n ** 8n);
  }, 240_000);

  it("still fails a transaction its sender cannot pay", async () => {
    const failure = await createRunner()
      .interpret(`load sim
load testcomposer
sim:fork --using anvil (
  sim:set-code ${BLOCK_GATED} ${BLOCK_GATED_BYTECODE}
  sim:set-balance @me 1e15
  exec ${BLOCK_GATED} ping() --gas 200000 --max-fee-per-gas 1e11
)`)
      .then(
        () => undefined,
        (err: Error) => err,
      );
    expect(failure?.message).to.match(/insufficient funds/i);

    // The operator's transaction, sent before it, is not left waiting.
    const rpc = (method: string, params: unknown[] = []) =>
      getPublicClient().request({ method, params } as any) as Promise<any>;
    expect(Number((await rpc("txpool_status")).pending)).to.equal(0);
    // And nobody signs for the operator any more.
    const sent = await rpc("eth_sendTransaction", [
      { from: OPERATOR, to: BLOCK_GATED },
    ]).then(
      () => "sent",
      () => "refused",
    );
    expect(sent).to.equal("refused");
  }, 240_000);
});
