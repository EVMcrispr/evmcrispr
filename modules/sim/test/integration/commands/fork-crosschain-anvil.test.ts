import "../../setup";
import { afterAll, beforeEach, describe, it } from "bun:test";
import { expect, getTransports, resetAnvil } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { gnosis } from "viem/chains";
import TestBridge, {
  EMITTER,
  EMITTER_BYTECODE,
} from "../../fixtures/test-bridge";

evml.use(TestBridge);

const SENDER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const ADDR = "0x59c2de8db2d1516bd9354ca31a58fea25eb37ba9";

function createRunner() {
  const logs: string[] = [];
  const evm = new Interpreter(evml.registry, {
    account: SENDER,
    // Gnosis reads from the test anvil itself, the node these forks swap:
    // coming back to it after Ethereum re-forks the URL the preload
    // declares (EVMCRISPR_FORK_URL_100), which anvil no longer reports.
    transports: getTransports(),
    onLog: (message: string) => logs.push(message),
  });
  evm.switchChainId(gnosis.id);
  return { evm, logs };
}

describe("Sim > commands > fork > cross-chain (anvil network swap)", () => {
  // The network swap re-forks the shared anvil node: start every test from
  // a healthy pinned gnosis fork (replacing a wedged node if the previous
  // swap left one), and restore it for whatever test file runs next.
  beforeEach(async () => {
    await resetAnvil();
  });
  afterAll(async () => {
    await resetAnvil();
  });

  it("preserves each chain's state across back-and-forth switches (dumpState/loadState)", async () => {
    const { evm } = createRunner();
    await evm.interpret(`load sim
load testbridge
sim:fork --using anvil (
  sim:set-balance ${ADDR} 111
  testbridge:assert-balance ${ADDR} 111
  switch 1
  testbridge:assert-balance ${ADDR} 0
  sim:set-balance ${ADDR} 222
  switch 100
  testbridge:assert-balance ${ADDR} 111
  switch 1
  testbridge:assert-balance ${ADDR} 222
)`);
  });

  it("runs each chain with its own id and gas limit", async () => {
    const LIMIT_ADDR = "0x59c2de8db2d1516bd9354ca31a58fea25eb37baa";
    // Contracts that return CHAINID and GASLIMIT. The transaction mines a
    // block: what one of the chain's own looks like is what is asked for.
    const env = (chain: string) => `
  sim:set-code ${ADDR} 0x465f5260205ff3
  sim:set-code ${LIMIT_ADDR} 0x455f5260205ff3
  exec ${ADDR} "touch()"
  print "${chain} id" @get(${ADDR} "id()(uint256)")
  print "${chain} limit" @get(${LIMIT_ADDR} "limit()(uint256)")`;
    const { evm, logs } = createRunner();
    await evm.interpret(`load sim
sim:fork --using anvil (${env("first")}
  switch 1${env("second")}
  switch 100${env("third")}
)`);
    const said = (what: string) =>
      Number(
        logs
          .find((line) => line.startsWith(what))
          ?.slice(what.length)
          .trim(),
      );
    expect([said("first id"), said("second id"), said("third id")]).to.eql([
      100, 1, 100,
    ]);
    // A block of Ethereum's holds more than twice what one of Gnosis's does.
    expect(said("second limit")).to.be.greaterThan(2 * said("first limit"));
    expect(said("third limit")).to.equal(said("first limit"));
  });

  it("delivers bridge transfers across the network swap", async () => {
    const { evm, logs } = createRunner();
    await evm.interpret(`load sim
load testbridge
sim:fork --using anvil (
  sim:set-code ${EMITTER} ${EMITTER_BYTECODE}
  testbridge:send 1 ${ADDR} 4242
  testbridge:deliver
  switch 1 (
    testbridge:assert-balance ${ADDR} 4242
  )
)`);

    expect(
      logs.some((l) =>
        l.includes(
          "test-bridge transfer from Gnosis to Ethereum is on its way",
        ),
      ),
    ).to.be.true;
  });
});
