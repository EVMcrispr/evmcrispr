import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  concatHex,
  getContractAddress,
  type Hex,
  keccak256,
  numberToHex,
  padHex,
  size,
  sliceHex,
} from "viem";
import type { ThresholdReview } from "../../src";
import { type Accounts, type Setup, transition } from "./nethermind";
import { checkRelay } from "./relay";
import type { Case } from "./run";

export async function checkDeployment(setup: Setup, review: ThresholdReview) {
  const { result, final } = await transition({ ...setup, tests: [] });
  assert.equal(result.receipts.length, setup.setup.length);
  for (const [i, raw] of setup.setup.entries()) {
    assert.equal(result.receipts[i].transactionHash, keccak256(raw));
    assert.equal(result.receipts[i].status, "0x1");
  }
  for (const pin of review.authorities) {
    for (const key of ["account", "validator"] as const) {
      const address = pin[key];
      const child = getContractAddress({ from: address, nonce: 1n });
      assert.equal(
        keccak256(final[address.toLowerCase()].code!),
        pin[`${key}CodeHash`],
      );
      assert.equal(
        keccak256(final[child.toLowerCase()].code!),
        pin[`${key}HelperCodeHash`],
      );
    }
    const account = final[pin.account.toLowerCase()];
    assert.equal(BigInt(account.nonce!), 2n);
    assert.equal(BigInt(account.balance), 10n ** 18n);
    const storage = new Map(
      Object.entries(account.storage!).map(([k, v]) => [BigInt(k), BigInt(v)]),
    );
    const read = (key: bigint) => storage.get(key) ?? 0n;
    const word = (v: bigint) => padHex(numberToHex(v));
    // FrameAccount8286 stores route, modules and validatorConfig at slots 0, 1 and 2.
    assert.equal(read(0n), 0n);
    const modules = keccak256(concatHex([word(11n), word(1n)]));
    assert.equal(read(BigInt(modules)), 1n);
    assert.equal(read(BigInt(keccak256(modules))), BigInt(pin.validator));
    const config = keccak256(concatHex([padHex(pin.validator), word(2n)]));
    assert.equal(read(BigInt(config)), BigInt(2 * size(pin.config) + 1));
    const begin = BigInt(keccak256(config));
    for (let i = 0; i < size(pin.config) / 32; i++) {
      assert.equal(
        read(begin + BigInt(i)),
        BigInt(sliceHex(pin.config, 32 * i, 32 * (i + 1))),
      );
    }
  }
  return final;
}

type Delta = { address: string; balanceWei: number; nonce: number };
type Trace = {
  payer?: string;
  gas?: number;
  deltas: Record<string, Delta>;
  approvals: { account: string; scope: number }[];
  validatorCallsFrom: string[];
  reverted: string[];
  reject?: string;
};
export async function settle(
  plan: Setup & { tests: Case[]; upstream: Case },
  review: ThresholdReview,
  initial: Accounts,
  positive: { raw: Hex; hash: Hex },
) {
  assert(process.env.EELS_PYTHON);
  const { tests, setup } = plan;
  const [first, second] = review.transfers;
  const sender = review.sender.toLowerCase(),
    payer = review.payer.toLowerCase();
  const sponsored = { sender, payer, first: first.to, second: second.to };
  const validator = review.authorities[0].validator;
  const data = execFileSync(
    process.env.EELS_PYTHON,
    [`${import.meta.dir}/execute.py`, "--compare"],
    {
      input: JSON.stringify({
        ...plan,
        receiver: first.to,
        sponsored: true,
        validator,
        authorities: review.toJSON().authorities,
      }),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const traces: Trace[] = JSON.parse(data);
  assert.equal(traces.length, tests.length);
  const { result, final } = await transition(plan);
  const rejected = tests.flatMap((test, i) =>
    "reject" in test
      ? [
          {
            index: setup.length + i,
            error:
              test.reject === "nonce too low"
                ? "frame transaction nonce too low"
                : "VERIFY frame reverted",
          },
        ]
      : [],
  );
  assert.deepEqual(result.rejected, rejected);
  const refusals = result.rejected.map(({ index, error }) => {
    const i = index - setup.length;
    const trace = traces[i];
    const stage =
      trace.reject === "nonce too low"
        ? "nonce"
        : trace.approvals.length
          ? "payment"
          : "execution";
    return { label: tests[i].label, stage, nethermind: error, eels: trace };
  });
  assert.equal(result.receipts.length, setup.length + 1);
  const receipt = result.receipts[setup.length];
  const i = tests.findIndex((test) => "status" in test);
  const signed = tests[i];
  assert.equal(receipt.transactionHash, review.sigHash);
  assert.equal(receipt.status, "0x1");
  const eels = traces[i];
  assert(eels.gas && eels.payer && !eels.reject);
  assert.deepEqual(eels.approvals, [
    { account: sender, scope: 2 },
    { account: payer, scope: 1 },
  ]);
  assert.deepEqual(eels.validatorCallsFrom, [sender, payer]);
  const deltas: Record<string, Delta> = Object.fromEntries(
    Object.entries(sponsored).map(([role, addr]) => {
      const before = initial[addr];
      const after = final[addr];
      return [
        role,
        {
          address: addr,
          balanceWei: Number(
            BigInt(after.balance) - BigInt(before?.balance ?? 0),
          ),
          nonce: Number(after.nonce ?? 0) - Number(before?.nonce ?? 0),
        },
      ];
    }),
  );
  // t8n has no receipt payer. Identify the sole fee debit separately from transfers.
  const gas = Number(receipt.gasUsed);
  const charged = Object.entries(sponsored).filter(
    ([role]) => deltas[role].balanceWei === -2 * gas,
  );
  assert.equal(charged.length, 1);
  const nethermind = {
    payer: charged[0][1],
    gas,
    deltas,
    status: Number(receipt.status),
    hash: receipt.transactionHash,
  };
  for (const client of [nethermind, eels]) {
    assert.equal(client.payer, payer);
    assert(client.gas && client.gas > 0);
    assert(
      BigInt(client.gas) * 2n <= review.maxCost &&
        review.maxCost <= review.worstCaseFeeWei,
    );
    assert.deepEqual(client.deltas, {
      sender: { address: sender, balanceWei: -19, nonce: 1 },
      payer: { address: payer, balanceWei: -2 * client.gas, nonce: 0 },
      first: { address: first.to, balanceWei: 7, nonce: 0 },
      second: { address: second.to, balanceWei: 12, nonce: 0 },
    });
  }
  return {
    eels: { ...eels, feeWei: 2 * eels.gas },
    nethermind: { ...nethermind, feeWei: 2 * gas },
    refusals,
    ...checkRelay(review, signed, positive),
  };
}
