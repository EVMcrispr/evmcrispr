import "../setup";
import { expect, it } from "bun:test";
import { getTransports } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { USDC_MAINNET, USDC_WHALE } from "../fixtures";

// Which transfer of a transaction a name stands for.

const run = (script: string) => {
  const evm = new Interpreter(evml.registry, {
    account: USDC_WHALE,
    transports: getTransports(),
  });
  evm.switchChainId(1);
  return evm.interpret(`load sim\nload bridges\nload safe\n${script}`);
};
const bridge = (amount: string, name: string) =>
  `bridges:bridge ${amount} ${USDC_MAINNET} to base --using CCTPv2 --async true => [${name}]`;
const MESSENGER = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d";

it("is the one its line made, also when a Safe inside the batch sent it", async () => {
  await run(`sim:fork --using revm (
  sim:set-balance @me 10e18
  safe:new @me -> ProxyCreation(address indexed, address) [$safe _]
  exec ${USDC_MAINNET} "transfer(address,uint256)" $safe 1000e6
  batch (
    safe:execute $safe (
      ${bridge("5e6", "$first")}
    )
    ${bridge("100e6", "$second")}
  ) $> $tx
  wait for $first
  sim:expect @bool(@bridges:status($first) == claimable)
  sim:expect @bool(@bridges:status($tx 0) == claimable)
  sim:expect @bool(@bridges:status($tx 1) == pending)
  sim:expect @bool(@bridges:status($second) == pending)
)`);
}, 120_000);

it("is not guessed in a fork that does again what another did", async () => {
  const fork = `sim:fork --using revm (
  sim:set-balance @me 10e18
  exec ${USDC_MAINNET} "approve(address,uint256)" ${MESSENGER} 1e12
  batch (
    ${bridge("5e6", "$first")}
    exec ${MESSENGER} "depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)" 7e6 6 0x0000000000000000000000001111111111111111111111111111111111111111 ${USDC_MAINNET} 0x0000000000000000000000000000000000000000000000000000000000000000 0 2000
  )
  wait for $first
)`;
  await expect(run(fork)).rejects.toThrow("nothing tells which");
  const caught = fork.replace("  wait for $first\n", "");
  await expect(run(`${caught}\n${fork}`)).rejects.toThrow(
    "nothing tells which",
  );
}, 120_000);

it("says that a smart batch gives no transfer to name", async () => {
  await expect(
    run(`sim:fork --using revm (
  batch !(
    ${bridge("5e6", "$first")}
  )
)`),
  ).rejects.toThrow("smart batch");
}, 120_000);
