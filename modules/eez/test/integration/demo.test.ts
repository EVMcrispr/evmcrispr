import "../setup";
import { beforeAll, describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import { L1_ID, readTestnets, runner } from "../forks";

/**
 * The showcase script, on forks of ChiadoX: prove membership in zero
 * knowledge, admit yourself on L1, and let an L1 contract mint a badge on
 * the rollup (atomically), with every contract compiled and deployed
 * inline. The narrated version is the "Combining with circom" section of
 * the website's EEZ guide (apps/evmcrispr-website/src/content/docs/guides/eez.md),
 * which also verifies the badge on the rollup's explorer: a contract
 * deployed on a fork has nothing to verify, so that step is left out here.
 * The rollup is read through \`switch\` blocks.
 */

const DEMO = `load eez
load circom
load contracts

switch gnosisChiado

set $circuit <<<CIRCOM
pragma circom 2.0.0;
include "circomlib@2.0.5/circuits/poseidon.circom";
template Member() {
    signal input secret;
    signal input commitment;
    component h = Poseidon(1);
    h.inputs[0] <== secret;
    h.out === commitment;
}
component main {public [commitment]} = Member();
CIRCOM

contracts:deploy @contracts:solidity(@circom:verifier($circuit ptau:dev)) > $verifier

set $gateSrc <<<SOL
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
interface IVerifier {
  function verifyProof(uint256[2] calldata a, uint256[2][2] calldata b,
    uint256[2] calldata c, uint256[1] calldata signals) external view returns (bool);
}
interface IBadge { function mint(address to) external; }
contract Gate {
  IVerifier public immutable verifier;
  uint256 public immutable commitment;
  mapping(address => bool) public admitted;
  constructor(IVerifier v, uint256 c) { verifier = v; commitment = c; }
  function admit(uint256[2] calldata a, uint256[2][2] calldata b,
      uint256[2] calldata c, uint256[1] calldata signals) external {
    require(signals[0] == commitment && verifier.verifyProof(a, b, c, signals), "bad proof");
    admitted[msg.sender] = true;
  }
  function mintBadge(IBadge badge) external {
    require(admitted[msg.sender], "not admitted");
    badge.mint(msg.sender);
  }
}
SOL

set $secret @circom:field.rand()
set $commitment @circom:poseidon($secret)
contracts:deploy @contracts:solidity($gateSrc contract:Gate) --constructor "constructor(address,uint256)" --constructor-args [$verifier $commitment] > $gate

circom:prove --circom $circuit --ptau dev --inputs [secret:$secret commitment:$commitment] > $proof
set [$a $b $c $signals] @circom:proof($proof)
exec $gate "admit(uint256[2],uint256[2][2],uint256[2],uint256[1])" $a $b $c $signals
assert [$gate::!{admitted(address)(bool) @me} == true] --because "only an admitted account may go on"

switch chiadoX

set $badgeSrc <<<SOL
// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
contract Badge {
  address public immutable gate;
  mapping(address => uint256) public balanceOf;
  mapping(address => string) public note;
  constructor(address g) { gate = g; }
  function mint(address to) external { require(msg.sender == gate, "only gate"); balanceOf[to] += 1; }
  function setNote(string calldata n) external { note[msg.sender] = n; }
}
SOL
contracts:deploy @contracts:solidity($badgeSrc) --constructor "constructor(address)" --constructor-args [@eez:proxy(gnosisChiado $gate)] > $badge
eez:deploy-proxy $gate

switch gnosisChiado
eez:deploy-proxy $badge
exec $gate mintBadge(address) @eez:proxy(chiadoX $badge)

switch chiadoX (
  print "badges on the rollup:" $badge::{balanceOf(address)(uint256) @me}
)

eez:on chiadoX (
  exec $badge setNote(string) "admitted on L1"
)
switch chiadoX (
  print "note on the rollup:" $badge::{note(address)(string) @eez:proxy(gnosisChiado @me)}
)
`;

describe("Eez > demo: ZK gate on L1, badge on the rollup", () => {
  beforeAll(() => {
    readTestnets();
  });

  for (const using of ["revm", "anvil"])
    it(`runs the whole showcase script end to end (${using})`, async () => {
      const logs: string[] = [];
      // Not indented: a heredoc ends at a line of its own marker.
      const body = DEMO.replace("load eez\n", "");
      await runner(L1_ID, (message) => logs.push(message)).interpret(
        `load sim\nload eez\nsim:fork --using ${using} (\n  sim:set-balance @me 10e18\n${body}\n)`,
      );
      const log = logs.join("\n");
      expect(log).to.match(/badges on the rollup:\s*1\b/);
      expect(log).to.match(/note on the rollup:\s*admitted on L1/);
    }, 600_000);
});
