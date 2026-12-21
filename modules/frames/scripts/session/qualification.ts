import assert from "node:assert/strict";
import { type Hex, keccak256 } from "viem";
import { hash } from "./store";
import type { Accounts, Seed } from "./wallet";

export interface Evidence {
  client: Hex;
  checks: string[];
  seedHash: Hex;
}
export type Qualified = { seed: Seed; evidence: Evidence };

export function checkEvidence(seed: Seed, evidence: Evidence, client: Hex) {
  assert.equal(evidence.client, client, "Requalify this Nethermind build");
  const outcomes =
    seed.profile === "protected"
      ? ["allowed", "recipient", "policy", "pre", "post", "caller"]
      : ["allowed", "recipient"];
  const roles = seed.validator ? ["owners", "validator"] : ["owners"];
  assert.deepEqual(
    evidence.checks,
    roles
      .flatMap((role) => outcomes.map((outcome) => `${role}:${outcome}`))
      .sort(),
    "Incomplete replay evidence",
  );
  assert.equal(
    evidence.seedHash,
    hash(seed),
    "Qualification belongs to another installation",
  );
}
function storage(a: Accounts[string]) {
  return new Map(
    Object.entries(a.storage ?? {})
      .filter(([, v]) => BigInt(v) !== 0n)
      .map(([k, v]) => [BigInt(k), BigInt(v)]),
  );
}

const hookHash =
  "0xd200d92dadaaf64668877848121ec5a6efb5e359db450dc37ac89aaea4188801";
// All deployed fixture contracts are immutable through a payment, except
// the two Safe hook counters. Protocol system contracts have their own rules.
export function checkInstall(
  seed: Seed,
  before: Accounts,
  after: Accounts,
  success: boolean,
) {
  let hooks = 0;
  for (const [key, original] of Object.entries(seed.alloc)) {
    if (!original.code || original.code === "0x") continue;
    const old = before[key],
      next = after[key];
    assert(old && next, "Missing deployed contract");
    assert.equal(next.code, original.code, "Changed deployed contract");
    if (key !== seed.account.toLowerCase())
      assert.equal(BigInt(next.nonce ?? 0), BigInt(original.nonce ?? 0));
    // The block history contract writes the parent hash on every transition.
    if (key === "0x0000f90827f1c53a10cb7a02335b175320002935") continue;
    const expected = storage(original);
    if (seed.profile === "protected" && keccak256(original.code) === hookHash) {
      hooks++;
      for (const slot of [2n, 3n]) {
        const count = (storage(old).get(slot) ?? 0n) + (success ? 1n : 0n);
        if (count) expected.set(slot, count);
      }
    }
    assert.deepEqual(
      storage(next),
      expected,
      `Unexpected installation change at ${key}`,
    );
  }
  assert.equal(hooks, seed.profile === "protected" ? 1 : 0);
}

// Source fixtures for these four system contracts are separate from the
// client binaries. Pin their initial values and retain runtime identity.
export function checkSystem(system: Accounts, alloc: Accounts) {
  assert.equal(
    hash(system),
    "0xdf3bc0b4ff0615a69d3a3c985c82f9f4028c0180852e4bb09357993f2f6568a8",
    "Unknown client predeploys",
  );
  for (const [key, expected] of Object.entries(system)) {
    const current = alloc[key];
    assert(
      current && current.code === expected.code,
      "Missing or changed predeploy",
    );
    assert.equal(BigInt(current.nonce ?? 0), BigInt(expected.nonce ?? 0));
  }
}
