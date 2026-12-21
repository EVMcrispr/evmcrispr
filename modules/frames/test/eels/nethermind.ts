// Replay the same signed transactions with the pinned Nethermind transition tool.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodeProofFrameTransaction } from "@evmcrispr/viem-frames";
import { keccak256, numberToHex, toRlp, zeroHash } from "viem";
import type { Fixtures } from "./run";

type Result = {
  rejected: { index: number; error: string }[];
  receipts: {
    transactionHash: string;
    gasUsed: string;
    status: string;
    logs: { address: `0x${string}`; topics: string[]; data: `0x${string}` }[];
  }[];
};
export type Accounts = Record<
  string,
  {
    nonce?: string;
    balance: string;
    code?: `0x${string}`;
    storage?: Record<string, `0x${string}`>;
  }
>;

function check(
  { setup, tests, helper, receiver, pq }: Fixtures,
  { receipts, rejected }: Result,
  final: Accounts,
) {
  const refused = tests.flatMap((test, i) =>
    "reject" in test
      ? [
          {
            index: setup.length + i,
            error: {
              "VERIFY frame failed": "VERIFY frame reverted",
              "proof frame claim does not hold":
                "PROOF frame claim does not hold",
              "nonce too low": "frame transaction nonce too low",
            }[test.reject],
          },
        ]
      : [],
  );
  assert.deepEqual(rejected, refused);
  assert.equal(receipts.length, setup.length + tests.length - refused.length);
  for (const [i, raw] of setup.entries()) {
    assert.equal(receipts[i].transactionHash, keccak256(raw));
    assert.equal(receipts[i].status, "0x1");
  }
  let index = setup.length;
  let received = 0n;
  const senders = new Map<string, { balance: bigint; nonce: bigint }>();
  for (const test of tests) {
    if ("reject" in test) continue;
    const receipt = receipts[index++];
    assert.equal(receipt.transactionHash, test.hash, test.label);
    // t8n flattens per-frame receipts to one aggregate success bit.
    assert.equal(
      receipt.status,
      test.status.includes(0) ? "0x0" : "0x1",
      test.label,
    );
    const { sender, nonce } = decodeProofFrameTransaction(test.raw);
    if (pq)
      console.log(
        test.label,
        receipt.transactionHash,
        "payer",
        sender,
        "gas",
        Number(receipt.gasUsed),
        "status",
        receipt.status,
      );
    const account = senders.get(sender) ?? { balance: 10n ** 18n, nonce: 2n };
    assert.equal(nonce, account.nonce, test.label);
    const sent = BigInt(test.transferred ?? 0);
    received += sent;
    account.balance -= 2n * BigInt(receipt.gasUsed) + sent;
    account.nonce++;
    senders.set(sender, account);
  }
  for (const [address, account] of senders) {
    assert.equal(BigInt(final[address].balance), account.balance);
    assert.equal(BigInt(final[address].nonce!), account.nonce);
  }
  assert.equal(BigInt(final[receiver].balance), received);
  assert.equal(BigInt(final[helper.toLowerCase()].balance), 10n ** 22n);
  console.log(
    "Nethermind passed",
    tests.length,
    "cases including",
    refused.length,
    "rejections",
  );
}

// Block processing needs the execution-request predeploys. Reuse the pinned
// client's own test data rather than vendoring four more bytecode fixtures.
async function predeploys(root: string) {
  const genesis = await Bun.file(
    join(root, "tools/Evm/Evm.Test/testdata/33/alloc.json"),
  ).json();
  const accounts = Object.fromEntries(
    Object.entries(genesis).filter(([a]) => /7002$|7251$/.test(a)),
  );
  const source = await Bun.file(
    join(root, "src/Nethermind/Nethermind.Core.Test/Eip8282TestConstants.cs"),
  ).text();
  const codes = [...source.matchAll(/FromHexString\("(0x[0-9a-fA-F]+)"/g)];
  assert.equal(codes.length, 2);
  const addresses = [
    "0x0000BFF46984E3725691FA540A8C7589300D8282",
    "0x000064D678505AD48F8CCB093BC65613800E8282",
  ];
  for (const [i, address] of addresses.entries())
    accounts[address] = {
      code: codes[i][1],
      nonce: "0x1",
      balance: "0x0",
      storage: {},
    };
  return accounts;
}

export async function replay(plan: Fixtures) {
  const { result, final } = await transition(plan);
  check(plan, result, final);
  return { result, final };
}

export type Setup = Pick<Fixtures, "owner" | "helper" | "setup">;
export async function transition(
  plan: Setup & { tests: { raw: `0x${string}` }[] },
) {
  const funded: Accounts[string] = {
    balance: numberToHex(10n ** 22n),
    nonce: "0x0",
    code: "0x",
    storage: {},
  };
  return transitionFromState({ [plan.owner]: funded, [plan.helper]: funded }, [
    ...plan.setup,
    ...plan.tests.map((t) => t.raw),
  ]);
}

export const coinbase = `0x${"44".repeat(20)}`;

export async function transitionFromState(
  initial: Accounts,
  transactions: readonly `0x${string}`[],
  traceHash?: `0x${string}`,
) {
  assert(
    process.env.NETHERMIND_ROOT,
    "Set NETHERMIND_ROOT to the built source tree",
  );
  const root = resolve(process.env.NETHERMIND_ROOT);
  const alloc = { ...(await predeploys(root)), ...initial };
  const cwd = mkdtempSync(join(tmpdir(), "frames-"));
  try {
    await Bun.write(join(cwd, "alloc.json"), JSON.stringify(alloc));
    await Bun.write(join(cwd, "txs.rlp"), toRlp([...transactions]));
    await Bun.write(
      join(cwd, "env.json"),
      JSON.stringify({
        currentCoinbase: coinbase,
        currentDifficulty: "0x0",
        currentGasLimit: numberToHex(200_000_000),
        currentNumber: "0x1",
        currentTimestamp: numberToHex(1_800_000_000),
        currentBaseFee: "0x1",
        currentRandom: zeroHash,
        currentExcessBlobGas: "0x0",
        parentBeaconBlockRoot: zeroHash,
        withdrawals: [],
        blockHashes: { 0: zeroHash },
        currentSlotNumber: "0x1",
      }),
    );
    execFileSync(
      "dotnet",
      [
        join(root, "tools/artifacts/bin/Evm/release/Evm.dll"),
        "t8n",
        ...(traceHash ? ["--trace", "--trace.nostack"] : []),
        "--state.fork",
        "Eip8141Prototype",
        "--state.chainid",
        "31337",
        "--state.reward",
        "-1",
        "--input.alloc",
        "alloc.json",
        "--input.txs",
        "txs.rlp",
        "--input.env",
        "env.json",
        "--output.result",
        "result.json",
        "--output.alloc",
        "final.json",
      ],
      { cwd, stdio: "inherit" },
    );
    const result: Result = await Bun.file(join(cwd, "result.json")).json();
    const final: Accounts = await Bun.file(join(cwd, "final.json")).json();
    const trace: { pc: number; opName: string }[] = traceHash
      ? (await Bun.file(join(cwd, `trace-0-${traceHash}.jsonl`)).text())
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    result.rejected ??= [];
    return { result, final, trace };
  } finally {
    rmSync(cwd, { recursive: true });
  }
}
