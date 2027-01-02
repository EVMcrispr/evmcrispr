import "../setup";
import { beforeAll, describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import { failure, L2_ID, readTestnets, runner, VALUE_RUNTIME } from "../forks";

/** A \`Value\` on Chiado, installed by the script that calls it. */
const VALUE_L1 = "0x00000000000000000000000000000000000e2e11";

/**
 * A Safe as the batching vehicle, on forks of ChiadoX: browser wallets
 * refuse EIP-5792 batches on chains they do not list, while `safe:execute`
 * is an ordinary transaction to the Safe. The Safe contracts are the
 * module's zero-salt CREATE2 deployment on the rollup. The Safe's one
 * transaction reads Chiado and calls it: two calls through proxies, both
 * composed in it.
 */

/** Anvil #1: any account whose rollup balance is not exactly 1 wei. */
const FUNDED = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

for (const using of ["revm", "anvil"])
  describe(`Eez > a Safe on the rollup, on forks of ChiadoX (${using})`, () => {
    beforeAll(() => {
      readTestnets();
    });

    it(`earns the whale badge: the rollup Safe asserts Chiado state and mints there in one Safe transaction`, async () => {
      await runner(L2_ID).interpret(`load sim
load eez
load contracts
load safe
sim:fork --using ${using} (
  sim:set-balance @me 10e18
  set $minterSrc <<<SOL
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
interface IBadge { function mint(address to) external; }
contract Minter {
  function mintBadge(IBadge badge) external { badge.mint(msg.sender); }
}
SOL
  contracts:deploy @contracts:solidity($minterSrc) > $minter
  switch gnosisChiado
  sim:set-balance @me 10e18
  set $badgeSrc <<<SOL
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
contract Badge {
  address public immutable minter;
  mapping(address => uint256) public balanceOf;
  constructor(address m) { minter = m; }
  function mint(address to) external { require(msg.sender == minter, "only minter"); balanceOf[to] += 1; }
}
SOL
  contracts:deploy @contracts:solidity($badgeSrc) --constructor "constructor(address)" --constructor-args [@eez:proxy(chiadoX $minter)] > $badge
  eez:deploy-proxy $minter
  switch chiadoX
  eez:deploy-proxy $badge
  safe:new @me -> ProxyCreation(address indexed, address) [$safe _]
  send $safe --value 1e15
  set $minterOnChiado @eez:on(gnosisChiado @eez:proxy(chiadoX $minter))
  safe:execute $safe --gas 1500000 (
    assert [@balance!(ETH $safe) >= 1e15] --because "the badge is for those who hold ETH on L2"
    assert [@eez:on!(gnosisChiado $badge::!{minter()(address)}) == $minterOnChiado] --because "the badge lets only its minter mint"
    exec $minter mintBadge(address) @eez:proxy(gnosisChiado $badge)
  )
  switch gnosisChiado (
    sim:expect @bool(@get($badge "balanceOf(address)(uint256)" $safe) == 1)
  )
)`);
    }, 600_000);

    it(`reverts the Safe transaction when the cross-chain assertion fails`, async () => {
      const script = (condition: string) => `load sim
load eez
load safe
sim:fork --using ${using} (
  sim:set-balance @me 10e18
  safe:new @me -> ProxyCreation(address indexed, address) [$safe _]
  safe:execute $safe (
    assert [@eez:on!(gnosisChiado @balance!(XDAI ${FUNDED})) ${condition}] --because "this check has to fail"
  )
)`;
      // The same transaction goes through when the assertion holds: what
      // fails below is the assertion (the Safe reports no more than that its
      // transaction failed).
      await runner(L2_ID).interpret(script(">= 0"));
      const err = await failure(runner(L2_ID).interpret(script("== 1")));
      expect(err?.message).to.include("Transaction failed");
    }, 300_000);

    it(`leaves Chiado as it was when the Safe transaction that changed it fails`, async () => {
      await runner(L2_ID).interpret(`load sim
load eez
load safe
sim:fork --using ${using} (
  switch gnosisChiado (
    sim:set-code ${VALUE_L1} ${VALUE_RUNTIME}
  )
  sim:set-balance @me 10e18
  eez:deploy-proxy ${VALUE_L1}
  safe:new @me -> ProxyCreation(address indexed, address) [$safe _]
  safe:execute $safe (
    exec @eez:proxy(gnosisChiado ${VALUE_L1}) setValue(uint256) 7
    assert [@balance!(ETH $safe) == 12345] --because "this check has to fail"
  ) -!> $failed
  switch gnosisChiado (
    sim:expect @bool(@get(${VALUE_L1} "value()(uint256)") == 0)
  )
)`);
    }, 300_000);
  });
