import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  finalizeProofFrameTransaction,
  type ProofFrameRequest,
  reviewProofFrameTransaction,
  verifyProofFrameSignatures,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  createPublicClient,
  createTestClient,
  type Hex,
  http,
  numberToHex,
  zeroAddress,
  zeroHash,
} from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
import { checkEvidence } from "../../scripts/session/qualification";
import { hash } from "../../scripts/session/store";
import { predeploys, probeClient } from "../../scripts/session/transition";
import {
  assertSeed,
  fixtureSigners,
  type Seed,
  walletRequest,
} from "../../scripts/session/wallet";
import {
  type Accounts,
  coinbase,
  transition,
  transitionFromState,
} from "../eels/nethermind";
import { capture, fixtureReplay, recording, sample } from "../session/samples";
import {
  assertNativeCalls,
  checkWalletInterface,
  first,
  maxFeeWei,
  second,
  transfers,
} from "./native-fork";
import type { setupSafe } from "./safe-fork";
import { type ProofSigner, proofSignatures, signers } from "./treasury-fork";

// A signed contract creation logs CHAINID. The stock CLI applies the
// requested ID to transaction validation but uses 1 for the EVM provider.
export const stock = process.env.EVMCRISPR_T8N_STOCK === "1";
async function probeChainId() {
  const raw = await fixtureOwner.signTransaction({
    type: "eip1559",
    chainId: 31337,
    nonce: 0,
    gas: 2000000n,
    maxFeePerGas: 10n,
    maxPriorityFeePerGas: 1n,
    data: "0x465f5fa100",
  });
  if (fixtureReplay) {
    assertFixturesOnly();
    console.log("Recorded wallet fixtures · no Nethermind process");
    return;
  }
  const { result } = await transition({
    owner: fixtureOwner.address,
    helper: zeroAddress,
    setup: [raw],
    tests: [],
  });
  expect(result.rejected).toEqual([]);
  const [receipt] = result.receipts;
  expect(receipt.status).toBe("0x1");
  const chainId = BigInt(receipt.logs[0].topics[0]);
  console.log("Nethermind EVM CHAINID", chainId);
  expect(chainId).toBe(stock ? 1n : 31337n);
}
function assertFixturesOnly() {
  if (recording || stock || process.env.EVMCRISPR_SEED_DIR)
    throw Error("Fixture playback cannot qualify a deployment");
}
const checks = new WeakMap<Seed, string[]>();
let checked: Promise<void> | undefined;
function storage(account: Accounts[string]) {
  return new Map(
    Object.entries(account.storage ?? {})
      .filter(([, v]) => BigInt(v) !== 0n)
      .map(([k, v]) => [BigInt(k), BigInt(v)]),
  );
}

async function allocation(node: LocalNode) {
  const client = createTestClient({ mode: "anvil", transport: http(node.url) });
  const state = await client.dumpState();
  const { accounts } = JSON.parse(
    gunzipSync(Buffer.from(state.slice(2), "hex")).toString(),
  );
  const alloc: Accounts = {};
  for (const [address, value] of Object.entries(accounts) as [
    string,
    { nonce: number; balance: Hex; code: Hex; storage: Record<string, Hex> },
  ][]) {
    alloc[address.toLowerCase()] = {
      ...value,
      nonce: numberToHex(value.nonce),
    };
  }
  return alloc;
}

async function transaction(request: ProofFrameRequest, keys: ProofSigner[]) {
  const review = reviewProofFrameTransaction(request);
  const proofs = await proofSignatures(review, keys);
  await verifyProofFrameSignatures(review, proofs);
  const { rawTransaction } = finalizeProofFrameTransaction(review, proofs);
  return { raw: rawTransaction, hash: review.sigHash };
}

type Actions = ReturnType<typeof transfers>;
export async function replayWallet(
  seed: Seed,
  label: string,
  request: (
    actions: Actions,
    keys: ProofSigner[],
  ) => Promise<ProofFrameRequest>,
  validator?: Address,
) {
  for (const outcome of ["allowed", "recipient"] as const) {
    const actions =
      outcome === "allowed"
        ? transfers()
        : [...transfers(13n), { to: first, value: 17n }];
    await replayBatch(
      seed,
      label,
      (signers) => request(actions, signers),
      validator,
      outcome,
      actions,
    );
    if (stock) break;
  }
}
export async function replayBatch(
  seed: Seed,
  label: string,
  request: (keys: ProofSigner[]) => Promise<ProofFrameRequest>,
  validator: Address | undefined,
  outcome: "allowed" | "recipient" | "pre" | "post" | "caller" | "policy",
  actions: Readonly<Actions>,
  hook?: Address,
  control?: LocalNode,
) {
  await (checked ??= probeChainId());
  // Only deliberate negative hook controls use a modified installation.
  const initial = control ? await allocation(control) : seed.alloc;
  const ep = seed.entryPoint.toLowerCase();
  expect(initial[ep].code?.length).toBeGreaterThan(2);
  const success = outcome === "allowed";
  const available = fixtureSigners(seed);
  const keys = validator
    ? available.filter((k) => k.address === seed.validatorSigner)
    : available.slice(0, seed.threshold);
  const nonce = BigInt(initial[seed.account.toLowerCase()].nonce!);
  const payment = walletRequest(
    seed,
    nonce,
    [...actions],
    maxFeeWei,
    keys.map((k) => k.address),
    validator,
  );
  // Keep the original, independently built fixture request as an oracle.
  expect(payment).toEqual(await request(keys));
  const wallet = payment.sender.toLowerCase();
  // Rebuild the Safe verifier arguments as well as PROOF for a different signer.
  const unauthorized = [signers[0], ...keys.slice(1)];
  const bad = await transaction(await request(unauthorized), unauthorized);
  const good = await transaction(payment, keys);
  const raw = [bad.raw, good.raw, good.raw];
  const execute = () =>
    transitionFromState(initial, raw, stock ? undefined : good.hash);
  const id = `${validator ? "validator" : "owners"}:${outcome}`;
  const { result, final, trace } =
    fixtureReplay || recording
      ? await sample(
          `control-${seed.profile}-${id.replace(":", "-")}`,
          initial,
          raw,
          0,
          execute,
        )
      : await execute();
  // Both Frames7579 profiles start with the other wallet installed. No
  // payment may change its balance, nonce, roles or the shared module.
  if (seed.profile === "kernel" || seed.profile === "nexus") {
    for (const [address, before] of Object.entries(initial)) {
      if (
        !before.code ||
        before.code === "0x" ||
        [wallet, first, second].includes(address)
      )
        continue;
      const after = final[address];
      expect(BigInt(after.balance)).toBe(BigInt(before.balance));
      expect(BigInt(after.nonce ?? 0)).toBe(BigInt(before.nonce ?? 0));
      expect(storage(after)).toEqual(storage(before));
    }
  }
  expect(storage(final[ep])).toEqual(storage(initial[ep]));
  expect(BigInt(final[ep].balance)).toBe(BigInt(initial[ep].balance));
  expect(storage(final[wallet])).toEqual(storage(initial[wallet]));
  expect(BigInt(initial[wallet].nonce!)).toBe(payment.nonce);
  if (stock) {
    expect(result.rejected).toEqual(
      [0, 1, 2].map((index) => ({ index, error: "VERIFY frame reverted" })),
    );
    expect(result.receipts).toHaveLength(0);
    expect(BigInt(final[wallet].nonce!)).toBe(payment.nonce);
    for (const a of [first, second, wallet])
      expect(BigInt(final[a].balance)).toBe(BigInt(initial[a].balance));
    expect(BigInt(final[coinbase]?.balance ?? 0)).toBe(
      BigInt(initial[coinbase]?.balance ?? 0),
    );
    if (hook)
      expect(storage(final[hook.toLowerCase()])).toEqual(
        storage(initial[hook.toLowerCase()]),
      );
    console.log(label, "stock CLI blocked during VERIFY");
    return [];
  }
  expect(result.rejected).toEqual([
    { index: 0, error: "VERIFY frame reverted" },
    { index: 2, error: "frame transaction nonce too low" },
  ]);
  expect(result.receipts).toHaveLength(1);
  const [receipt] = result.receipts;
  expect(receipt.transactionHash).toBe(good.hash);
  expect(receipt.status).toBe(success ? "0x1" : "0x0");
  expect(BigInt(final[wallet].nonce!)).toBe(payment.nonce + 1n);
  // The block charges a 1 wei base fee and the signer offers a 1 wei tip.
  expect(payment.fees.maxPriorityFeePerGasWei).toBe(1n);
  expect(
    BigInt(final[coinbase].balance) - BigInt(initial[coinbase]?.balance ?? 0),
  ).toBe(BigInt(receipt.gasUsed));
  const fee = BigInt(receipt.gasUsed) * 2n;
  expect(fee).toBeGreaterThan(0n);
  expect(fee).toBeLessThanOrEqual(payment.fees.maxFeeWei);
  expect(BigInt(initial[wallet].balance) - BigInt(final[wallet].balance)).toBe(
    fee + (success ? 19n : 0n),
  );
  for (const [address, value] of [
    [first, 7n],
    [second, 12n],
  ] as const)
    expect(
      BigInt(final[address].balance) - BigInt(initial[address].balance),
    ).toBe(success ? value : 0n);
  // Recognize the two branches of the receiver bytecode in the wallet fixtures.
  // A reverted receipt alone cannot show that the first payment ran.
  const attempts = trace.flatMap(({ pc, opName }, i) => {
    if (pc !== 0 || opName !== "CALLVALUE") return [];
    const ops = trace
      .slice(i, i + 11)
      .map((step) => step.opName)
      .join(" ");
    const prefix = "CALLVALUE PUSH1 EQ ISZERO PUSH1 JUMPI ";
    if (!ops.startsWith(prefix)) return [];
    const branch = ops.slice(prefix.length);
    if (branch.startsWith("PUSH0 PUSH0 REVERT")) return ["REVERT"];
    expect(branch).toBe("JUMPDEST CALLER PUSH0 PUSH0 LOG1");
    return ["LOG1"];
  });
  expect(attempts).toEqual(
    outcome === "recipient"
      ? ["LOG1", "REVERT"]
      : success || outcome === "post"
        ? ["LOG1", "LOG1"]
        : [],
  );
  assertNativeCalls(payment.sender, receipt.logs, success);
  if (!success) expect(receipt.logs).toEqual([]);
  for (const { to } of actions)
    if (to !== first && to !== second)
      expect(BigInt(final[to]?.balance ?? 0)).toBe(
        BigInt(initial[to]?.balance ?? 0),
      );
  if (hook) {
    const expected = storage(initial[hook.toLowerCase()]);
    // Safe7579TestHook stores preCount and postCount after its two addresses.
    if (success)
      for (const slot of [2n, 3n])
        expected.set(slot, (expected.get(slot) ?? 0n) + 1n);
    expect(storage(final[hook.toLowerCase()])).toEqual(expected);
  }
  console.log(
    label,
    outcome,
    receipt.transactionHash,
    "status",
    receipt.status,
    "gas",
    BigInt(receipt.gasUsed),
    "fee",
    fee,
  );
  checks.set(seed, [...(checks.get(seed) ?? []), id]);
  return receipt.logs;
}

export async function startReplay() {
  const node = await startNode([
    "--chain-id",
    "31337",
    "--timestamp",
    "1800000000",
  ]);
  const client = createTestClient({ mode: "anvil", transport: http(node.url) });
  await client.setBlockTimestampInterval({ interval: 1 });
  return node;
}

export async function checkSafeSeed(
  node: LocalNode,
  fixture: Awaited<ReturnType<typeof setupSafe>>["plain"],
  profile: "plain" | "safe7579" | "protected",
) {
  await fixture.profile();
  const { safe } = fixture;
  return checkSeed(node, {
    profile,
    account: fixture.wallet,
    entryPoint: safe.entryPoint,
    owners: safe.owners.map((o) => o.address),
    threshold: 2,
    ...(profile === "plain"
      ? {}
      : {
          validator: safe.validator,
          validatorSigner: safe.validatorSigner.address,
        }),
  });
}

export async function checkSeed(
  node: LocalNode,
  meta: Omit<Seed, "alloc" | "genesisHash">,
) {
  const client = createPublicClient({ transport: http(node.url) });
  expect(await client.getChainId()).toBe(31337);
  const seed: Seed = {
    ...meta,
    genesisHash: (await client.getBlock({ blockNumber: 0n })).hash!,
    alloc: await allocation(node),
  };
  assertSeed(seed);
  await checkWalletInterface(
    node,
    seed.account,
    seed.profile === "kernel" || seed.profile === "protected" ? 1 : 0,
  );
  expect(() => assertSeed({ ...seed, genesisHash: zeroHash })).toThrow();
  expect(() =>
    assertSeed({ ...seed, threshold: seed.threshold + 1 }),
  ).toThrow();
  const changed = structuredClone(seed);
  changed.alloc[seed.account.toLowerCase()].storage = {};
  expect(() => fixtureSigners(changed)).toThrow();
  const owners = seed.owners.slice(0, seed.threshold);
  expect(fixtureSigners(seed).map((k) => k.address)).toEqual([
    ...seed.owners,
    ...(seed.validatorSigner ? [seed.validatorSigner] : []),
  ]);
  expect(walletRequest(seed, 2n, transfers(), maxFeeWei, owners).nonce).toBe(
    2n,
  );
  return seed;
}

let qualifiedClient: Promise<Hex> | undefined;
export async function exportSeed(seed: Seed) {
  const dir = process.env.EVMCRISPR_SEED_DIR;
  if (stock || fixtureReplay || (!dir && !recording)) return;
  const client = await (qualifiedClient ??= probeClient());
  assertSeed(seed);
  const evidence = {
    client,
    checks: (checks.get(seed) ?? []).sort(),
    seedHash: hash(seed),
  };
  checkEvidence(seed, evidence, client);
  if (recording) {
    capture(seed.profile, { seed, evidence });
    capture("system", await predeploys());
  }
  if (!dir) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${seed.profile}.json`);
  writeFileSync(path, JSON.stringify({ seed, evidence }), {
    mode: 0o600,
    flag: "wx",
  });
  expect(await Bun.file(path).json()).toEqual({ seed, evidence });
}
