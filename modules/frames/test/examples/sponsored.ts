// Disposable identities and disposable local state only. Never submit these actions.
import assert from "node:assert/strict";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import { type Address, custom, type Hex, padHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  encodeThresholdPolicy,
  finalizeThresholdTransaction,
  reviewThresholdTransaction,
  type ThresholdPolicy,
  thresholdAccount,
} from "../../src";
import type { Setup } from "../eels/nethermind";
import type { Builders, Call, Case } from "../eels/run";
import { checkDeployment, settle } from "../eels/settlement";
import { leanSphincsTestSigner } from "../eels/signer";
import { type Identity, signProofs, thresholdFixture } from "../eels/threshold";

export async function sponsored(
  builders: Builders,
  setup: Setup & { upstream: Case },
) {
  const { send, receiver: first } = builders;
  const second = "0x2222222222222222222222222222222222222222";
  const key = privateKeyToAccount(padHex("0x23"));
  const sponsor = privateKeyToAccount(padHex("0x42"));
  const spare = privateKeyToAccount(padHex("0x67"));
  const pq = await leanSphincsTestSigner();
  const { validator, select, sign, maxFee } = await thresholdFixture(builders);
  const install = async (policy: ThresholdPolicy) => {
    const account = await builders.account(
      0,
      validator,
      encodeThresholdPolicy(policy),
    );
    return thresholdAccount(account, validator, policy);
  };
  const senderPin = await install({
    threshold: 2,
    keys: [key.address, pq.publicKey, spare.address],
    targets: [first, second],
    maxSpend: 19n,
    maxFee,
    sponsoredSender: zeroAddress,
  });
  const sender = senderPin.account;
  const payment = {
    ...senderPin.policy,
    threshold: 1,
    keys: [sponsor.address],
    maxFee: 6_000_000_000_000n,
    sponsoredSender: sender,
  };
  const payerPin = await install(payment);
  const payer = payerPin.account;
  const wrong = await install({ ...payment, sponsoredSender: spare.address });
  const chainId = 31337;
  const offline = custom({
    request: async () => {
      throw Error("Offline example");
    },
  });
  const interpreter = new Interpreter(createEvml().registry, {
    chainId,
    transports: { [chainId]: offline },
    account: sender,
  });
  const script = `send ${first} --value 7
send ${second} --value 12`;
  const nonce = 2n;
  const maxFeeWei = 5_000_000_000_000n;
  const review = reviewThresholdTransaction(
    {
      chainId,
      sender,
      payer,
      nonce,
      fees: { maxFeeWei, maxPriorityFeePerGasWei: 1n },
      senderKeys: [key.address, pq.publicKey],
      payerKeys: [sponsor.address],
      actions: await interpreter.interpret(script),
    },
    { sender: senderPin, payer: payerPin },
    { verifyLeanSphincs: pq.verify },
  );
  assert.equal(review.totalWei, 19n);
  const initial = await checkDeployment(setup, review);
  const authorized = [key, pq, sponsor];
  const signatures = await signProofs(authorized, review.sigHash);
  const {
    rawTransaction: raw,
    txHash: hash,
    verifiedKeys,
  } = await finalizeThresholdTransaction(review, signatures);
  assert.equal(hash, review.sigHash);
  const accepted: Case = {
    raw,
    hash,
    label: "sponsored EVML",
    approvals: [2, 1],
    claimKeys: [...senderPin.policy.keys, ...payerPin.policy.keys],
    status: [1, 1, 1, 1, 1, 1, 1],
  };

  // Sign raw negative controls to isolate one denial at a time.
  const tests: Case[] = [];
  const tail: Call = { ...send(12n), target: second };
  async function deny(
    label: string,
    stage: "execution" | "payment",
    options: {
      queries?: readonly Hex[];
      signers?: Identity[];
      last?: Call;
      fee?: bigint;
      target?: Address;
    } = {},
  ) {
    const target = options.target ?? payer;
    const calls = [
      select(2),
      select(1, target),
      send(7n),
      options.last ?? tail,
    ];
    tests.push({
      label,
      ...(await sign(
        sender,
        nonce,
        options.signers ?? authorized,
        calls,
        options.fee ?? maxFeeWei,
      )),
      ...builders.rejected,
      claimKeys: options.queries ?? [],
      approvals: stage === "payment" ? [2] : [],
    });
  }
  const senderQueries = senderPin.policy.keys;
  await deny("one sender vote", "execution", {
    signers: [key, sponsor],
    queries: senderQueries,
  });
  await deny("missing payer claim", "payment", {
    signers: [key, pq],
    queries: accepted.claimKeys,
  });
  await deny("wrong payer signer", "payment", {
    signers: [key, pq, privateKeyToAccount(padHex("0x04"))],
    queries: accepted.claimKeys,
  });
  await deny("wrong sponsored sender", "payment", {
    target: wrong.account,
    queries: senderQueries,
  });
  await deny("payer fee cap", "payment", {
    fee: payment.maxFee + 1n,
    queries: senderQueries,
  });
  await deny("sender fee cap", "execution", { fee: maxFee + 1n });
  await deny("late denied target", "execution", {
    last: { ...tail, target: spare.address },
  });
  await deny("aggregate overspend", "execution", {
    last: { ...tail, valueWei: 13n },
  });
  tests.push(accepted, {
    label: "stale replay",
    raw,
    hash,
    reject: "nonce too low",
    approvals: [],
  });
  const control = await builders.sign(builders.protocol, nonce, [
    builders.verify(),
    send(1n),
  ]);
  const evidence = await settle({ ...setup, tests }, review, initial, control);
  const unchanged = (address: Address) => ({
    address: address.toLowerCase(),
    balanceWei: 0,
    nonce: 0,
  });
  for (const { label, eels } of evidence.refusals) {
    assert.deepEqual(
      eels.deltas,
      {
        sender: unchanged(sender),
        payer: unchanged(
          label === "wrong sponsored sender" ? wrong.account : payer,
        ),
        first: unchanged(first),
        second: unchanged(
          label === "late denied target" ? spare.address : second,
        ),
      },
      label,
    );
  }
  console.log(
    JSON.stringify({ script, review, verifiedKeys, ...evidence }, null, 2),
  );
}
