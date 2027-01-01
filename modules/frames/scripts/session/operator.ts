import assert from "node:assert/strict";
import {
  finalizeProofFrameTransaction,
  proofFrameBudget,
  reviewProofFrameTransaction,
  verifyProofFrameSignatures,
} from "@evmcrispr/viem-frames";
import type { Hex } from "viem";
import type {
  NativeContext,
  NativeInfo,
  NativeIntent,
  NativeReceipt,
  NativeReview,
} from "../../../accounts/src/native-types";
import {
  checkEvidence,
  checkInstall,
  checkSystem,
  type Qualified,
} from "./qualification";
import { proofSignatures, rehearse } from "./rehearsal";
import { validate } from "./review";
import { hash, openStore } from "./store";
import {
  type Accounts,
  type ClientOutput,
  coinbase,
  type ExecutionClient,
} from "./transition";
import { openView } from "./view";
import { assertSeed, fixtureSigners, type Seed, walletRequest } from "./wallet";

class ConfirmedDrop extends Error {}

function checkTransition(
  seed: Seed,
  review: NativeReview,
  before: Accounts,
  { final, result }: ClientOutput,
): NativeReceipt {
  assert.deepEqual(result.rejected, []);
  assert.equal(result.receipts.length, 1);
  const [receipt] = result.receipts;
  assert.equal(receipt.transactionHash, review.txHash);
  const success = review.execution === "success";
  assert.equal(receipt.status, success ? "0x1" : "0x0");
  if (!success) assert.deepEqual(receipt.logs, []);
  const wallet = seed.account.toLowerCase(),
    ep = seed.entryPoint.toLowerCase();
  const gas = BigInt(receipt.gasUsed);
  const fee = gas * 2n;
  assert(gas > 0n && fee <= BigInt(review.intent.maxFeeWei));
  const delta = (key: string) =>
    BigInt(final[key]?.balance ?? 0) - BigInt(before[key]?.balance ?? 0);
  const recipients = new Map<string, bigint>();
  let total = 0n;
  for (const { to, value } of review.intent.calls) {
    const key = to.toLowerCase();
    const amount = success ? BigInt(value) : 0n;
    recipients.set(key, (recipients.get(key) ?? 0n) + amount);
    total += amount;
  }
  assert.equal(BigInt(final[wallet].nonce!), BigInt(review.info.nonce) + 1n);
  assert.equal(delta(wallet), -fee - total);
  assert.equal(delta(coinbase), gas + (recipients.get(coinbase) ?? 0n));
  assert.equal(delta(ep), 0n);
  checkInstall(seed, before, final, success);
  for (const [key, amount] of recipients)
    if (key !== coinbase) assert.equal(delta(key), amount);
  const { sessionId, genesisHash, revision } = review.info;
  return {
    context: {
      format: "native-local",
      chainId: 31337,
      sessionId,
      genesisHash,
      payer: seed.account,
      revision,
      txHash: review.txHash,
    },
    status: review.execution,
    fee: String(fee),
    gasUsed: String(gas),
    revision: revision + 1,
  };
}

// Only a confirmed drop before the local client receives the signed bytes
// is retryable. Once dispatched, an inconclusive result stops this session.
export async function dispatch(
  raw: Hex,
  send: (bytes: Hex) => Promise<ClientOutput | "dropped"> | "dropped",
  signal?: AbortSignal,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const output = await send(raw);
    if (output !== "dropped") return await output;
  }
  throw new ConfirmedDrop("Local transition unavailable");
}

export async function openSession(
  path: string,
  { seed, evidence }: Qualified,
  client: ExecutionClient,
) {
  assertSeed(seed);
  const keys = fixtureSigners(seed);
  checkEvidence(seed, evidence, client.digest);
  const initial = { ...client.system, ...seed.alloc };
  const pin = hash({
    version: 1,
    evidence,
    system: client.system,
    chain: 31337,
    baseFee: 1,
    coinbase,
    timestamp: 1800000000,
  });
  const db = openStore(path, pin, initial, evidence);
  const { state } = db;
  const open = async () => {
    checkSystem(client.system, state.alloc);
    checkInstall(seed, state.alloc, state.alloc, false);
    return openView(state.alloc, state.revision);
  };
  let view = await open().catch((error) => {
    db.close();
    throw error;
  });
  let closed = false;
  const account = seed.account.toLowerCase();
  function info(): NativeInfo {
    assert(!state.halted && !closed, "Session stopped");
    const {
      genesisHash,
      profile,
      account: address,
      owners,
      threshold,
      validator,
      validatorSigner,
    } = seed;
    const current = state.alloc[account];
    return {
      sessionId: state.id,
      revision: state.revision,
      genesisHash,
      profile,
      account: address,
      owners: [...owners],
      threshold,
      ...(validator ? { validator, validatorSigner } : {}),
      nonce: BigInt(current.nonce!).toString(),
      balance: BigInt(current.balance).toString(),
    };
  }
  async function prepare(input: NativeIntent) {
    const intent = structuredClone(input);
    const snapshot = info();
    const signers = validate(snapshot, intent);
    for (const { to } of intent.calls) {
      const key = to.toLowerCase();
      assert(
        key !== seed.entryPoint.toLowerCase() &&
          !Object.hasOwn(client.system, key),
        "Reserved recipient",
      );
    }
    const calls = intent.calls.map(({ to, value }) => ({
      to,
      value: BigInt(value),
    }));
    const request = walletRequest(
      seed,
      BigInt(snapshot.nonce),
      calls,
      BigInt(intent.maxFeeWei),
      signers,
      intent.validator,
    );
    assert.equal(proofFrameBudget(request, 1n).gasPrice, 2n, "Fee cap too low");
    const proof = reviewProofFrameTransaction(request);
    const execution = await rehearse(view.url, request);
    assert.equal(info().revision, snapshot.revision);
    const summary = {
      intent,
      info: snapshot,
      signers,
      execution,
      txHash: proof.sigHash,
      priorityFee: "1",
      gasLimits: request.frames.map(({ limits }) => ({
        execution: String(limits.execution),
        state: String(limits.state),
      })),
    };
    const review: NativeReview = { ...summary, digest: hash({ pin, summary }) };
    return { review, proof };
  }
  let queue = Promise.resolve();
  async function execute(
    intent: NativeIntent,
    digest: Hex,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const key = hash({ intent, digest });
    const stored = db.byDigest(key);
    if (stored) return stored;
    const { review, proof } = await prepare(intent);
    assert.equal(review.digest, digest, "Stale approval");
    signal?.throwIfAborted();
    try {
      await client.check();
    } catch (error) {
      db.halt();
      throw error;
    }
    signal?.throwIfAborted();
    const signatures = await proofSignatures(proof, keys);
    await verifyProofFrameSignatures(proof, signatures);
    const { rawTransaction } = finalizeProofFrameTransaction(proof, signatures);
    assert.equal(info().revision, review.info.revision);
    signal?.throwIfAborted();
    try {
      const output = await dispatch(
        rawTransaction,
        async (raw) => {
          assert.equal(info().revision, review.info.revision);
          await client.check();
          signal?.throwIfAborted();
          return client.execute(state.alloc, raw, state.revision);
        },
        signal,
      );
      assert.equal(info().revision, review.info.revision);
      checkSystem(client.system, output.final);
      const receipt = checkTransition(seed, review, state.alloc, output);
      const next = await openView(output.final, receipt.revision);
      try {
        db.save(receipt, output.final, key);
      } catch (e) {
        next.close();
        throw e;
      }
      view.close();
      view = next;
      return receipt;
    } catch (error) {
      if (!(error instanceof ConfirmedDrop) && error !== signal?.reason)
        db.halt();
      throw error;
    }
  }
  return {
    info,
    async prepare(input: NativeIntent) {
      return (await prepare(input)).review;
    },
    commit(input: NativeIntent, digest: Hex, signal?: AbortSignal) {
      const intent = structuredClone(input);
      const result = queue.then(() => execute(intent, digest, signal));
      queue = result.then(
        () => {},
        () => {},
      );
      return result;
    },
    lookup: (context: NativeContext) => db.lookup(context),
    async read(method: string, params: unknown[]) {
      const revision = info().revision;
      const value = await view.read(method, params);
      assert.equal(info().revision, revision);
      return value;
    },
    close() {
      closed = true;
      view.close();
      db.close();
    },
    async stop() {
      await queue;
      this.close();
    },
  };
}
export type Session = Awaited<ReturnType<typeof openSession>>;
