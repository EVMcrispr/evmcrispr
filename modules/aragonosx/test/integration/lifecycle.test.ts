import "../setup";
import { afterAll, describe, it } from "bun:test";
import {
  expect,
  getTransports,
  resetAnvil,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { mainnet } from "viem/chains";

/**
 * End-to-end story against the REAL OSx contracts on a mainnet fork:
 * create a DAO with the admin plugin, connect to it (served from the
 * new-dao cache), and route a grant through an admin proposal that
 * executes immediately. Every action executes on the fork, so a revert
 * anywhere fails the test.
 *
 * Runs against DRPC upstreams, so it needs a VITE_DRPC_API_KEY.
 */
describe("Aragonosx > lifecycle (mainnet fork)", () => {
  // The anvil network swap re-forks the shared node; restore the pinned
  // gnosis fork for whatever test file runs next.
  afterAll(async () => {
    await resetAnvil();
  });

  it("creates a DAO, connects and executes an admin proposal", async () => {
    const evm = new Interpreter(evml.registry, {
      account: TEST_ACCOUNT_ADDRESS,
      transports: getTransports(),
    });
    evm.switchChainId(mainnet.id);

    await evm.interpret(`load sim
load aragonosx
sim:fork --using anvil (
  aragonosx:new-dao admin @me [0x0000000000000000000000000000000000000000 0] => [$dao]
  aragonosx:connect $dao (
    aragonosx:propose admin --metadata "created by evmcrispr" (
      aragonosx:grant EXECUTE on dao to @me
    )
  )
  sim:expect @get($dao "hasPermission(address,address,bytes32,bytes)(bool)" $dao @me @aragonosx:permission("EXECUTE") 0x)
)`);

    // Reaching this point means createDao, executeProposal and the granted
    // permission check all succeeded on the fork.
    expect(true).to.be.true;
  }, 180_000);

  it("installs the multisig plugin through the real PSP", async () => {
    const evm = new Interpreter(evml.registry, {
      account: TEST_ACCOUNT_ADDRESS,
      transports: getTransports(),
    });
    evm.switchChainId(mainnet.id);

    // Multisig setup params: members, (onlyListed, minApprovals),
    // TargetConfig(target, operation), metadata — encoded against the
    // build metadata fetched from IPFS.
    await evm.interpret(`load sim
load aragonosx
sim:fork --using anvil (
  aragonosx:new-dao admin @me [0x0000000000000000000000000000000000000000 0] => [$dao]
  aragonosx:connect $dao (
    aragonosx:propose admin (
      aragonosx:install multisig [@me] [true 1] [0x0000000000000000000000000000000000000000 0] 0x00 => [$ms]
    )
  )
  sim:expect @get($dao "hasPermission(address,address,bytes32,bytes)(bool)" $dao $ms @aragonosx:permission("EXECUTE") 0x)
)`);

    // The multisig plugin was deployed, applied and holds EXECUTE_PERMISSION.
    expect(true).to.be.true;
  }, 180_000);

  const run = (block: string) => {
    const evm = new Interpreter(evml.registry, {
      account: TEST_ACCOUNT_ADDRESS,
      transports: getTransports(),
    });
    evm.switchChainId(mainnet.id);
    return evm.interpret(`load sim
load ens
load contracts
load aragonosx
set $none 0x0000000000000000000000000000000000000000
sim:fork --using anvil (
${block}
)`);
  };
  const canExecute = (plugin: string) =>
    `@get($dao "hasPermission(address,address,bytes32,bytes)(bool)" $dao ${plugin} @aragonosx:permission("EXECUTE") 0x)`;
  const canDoAnything = (who: string) =>
    `@get($dao "hasPermission(address,address,bytes32,bytes)(bool)" $dao ${who} @aragonosx:permission("ROOT") 0x)`;
  /** OSx's PluginSetupProcessor on mainnet. */
  const PSP = "0xE978942c691e43f65c1B7c7F8f1dc8cDF061B13f";

  it("upgrades an installed plugin to a newer build, then uninstalls it", async () => {
    const implementation =
      "@contracts:storageAt($ms 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)";
    const propose = (command: string) => `  aragonosx:connect $dao (
    aragonosx:propose admin (
      ${command}
    )
  )`;
    await run(`  aragonosx:new-dao admin @me [$none 0] => [$dao]
${propose("aragonosx:install multisig [@me] [true 1] --version 1.2 => [$ms]")}
  sim:expect ${canExecute("$ms")}
  set $before ${implementation}
${propose("aragonosx:upgrade $ms [$none 0] 0x1234 --version 1.3")}
  sim:expect ${canExecute("$ms")}
  sim:expect @bool(${implementation} != $before)
  sim:expect @bool(@get($ms "getMetadata()(bytes)") == 0x1234)
${propose("aragonosx:uninstall $ms")}
  sim:expect @bool(${canExecute("$ms")} == false)
  sim:expect @bool(${canDoAnything(PSP)} == false)`);
  }, 240_000);

  it("gives a new DAO its ENS subdomain and its URI", async () => {
    await run(`  aragonosx:new-dao admin @me [$none 0] --subdomain evmcrispr-test-dao --dao-uri "ipfs://evmcrispr" => [$dao]
  sim:expect @bool(@get($dao "daoURI()(string)") == "ipfs://evmcrispr")
  set $resolver @get(0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e "resolver(bytes32)(address)" @ens:namehash("evmcrispr-test-dao.dao.eth"))
  sim:expect @bool(@get($resolver "addr(bytes32)(address)" @ens:namehash("evmcrispr-test-dao.dao.eth")) == $dao)`);
  }, 240_000);
});
