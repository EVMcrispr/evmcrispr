// Replay the same signed transactions with the pinned Nethermind transition tool.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { type Hex, numberToHex, toRlp, zeroHash } from "viem";

export type Result = {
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

// Block processing needs the execution-request predeploys. Reuse the pinned
// client's own test data rather than vendoring four more bytecode fixtures.
export async function predeploys(root = process.env.NETHERMIND_ROOT) {
  assert(root);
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
  return Object.fromEntries(
    Object.entries(accounts).map(([k, v]) => [k.toLowerCase(), v]),
  ) as Accounts;
}

export type Setup = { owner: Hex; helper: Hex; setup: readonly Hex[] };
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
  height?: number,
) {
  assert(
    process.env.NETHERMIND_ROOT,
    "Set NETHERMIND_ROOT to the built source tree",
  );
  const root = resolve(process.env.NETHERMIND_ROOT);
  const alloc =
    height === undefined
      ? { ...(await predeploys(root)), ...initial }
      : initial;
  const revision = height ?? 0;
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
        currentNumber: numberToHex(revision + 1),
        currentTimestamp: numberToHex(1_800_000_000 + revision),
        currentBaseFee: "0x1",
        currentRandom: zeroHash,
        currentExcessBlobGas: "0x0",
        parentBeaconBlockRoot: zeroHash,
        withdrawals: [],
        blockHashes: { [revision]: zeroHash },
        currentSlotNumber: numberToHex(revision + 1),
      }),
    );
    await promisify(execFile)(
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
      { cwd, timeout: 60_000 },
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

import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { zeroAddress } from "viem";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";
export async function probeClient() {
  const root = process.env.NETHERMIND_ROOT;
  assert(root, "Set NETHERMIND_ROOT");
  const raw = await fixtureOwner.signTransaction({
    type: "eip1559",
    chainId: 31337,
    nonce: 0,
    gas: 2000000n,
    maxFeePerGas: 10n,
    maxPriorityFeePerGas: 1n,
    data: "0x465f5fa100",
  });
  const { result } = await transition({
    owner: fixtureOwner.address,
    helper: zeroAddress,
    setup: [raw],
    tests: [],
  });
  assert.equal(result.receipts.length, 1);
  assert.equal(
    BigInt(result.receipts[0].logs[0].topics[0]),
    31337n,
    "EVM CHAINID must be 31337",
  );
  const source = await Bun.file(
    join(root, "tools/Evm/Evm/T8n/T8nInputProcessor.cs"),
  ).arrayBuffer();
  assert.equal(
    createHash("sha256").update(new Uint8Array(source)).digest("hex"),
    "97b94de6be7f80e5ff06da24b9506a256047d076c9f08e8c5e81c6becbde13bb",
    "Unknown t8n configuration",
  );
  return clientDigest();
}
export async function clientDigest() {
  const root = process.env.NETHERMIND_ROOT;
  assert(root);
  const digest = createHash("sha256");
  for (const name of readdirSync(join(root, "tools/artifacts/bin/Evm/release"))
    .filter(
      (name) =>
        name.endsWith(".dll") &&
        (name === "Evm.dll" || name.startsWith("Nethermind.")),
    )
    .sort()) {
    digest.update(name);
    digest.update(
      new Uint8Array(
        await Bun.file(
          join(root, "tools/artifacts/bin/Evm/release", name),
        ).arrayBuffer(),
      ),
    );
  }
  return `0x${digest.digest("hex")}` as Hex;
}

export type ClientOutput = Awaited<ReturnType<typeof transitionFromState>>;
export interface ExecutionClient {
  digest: Hex;
  system: Accounts;
  check(): Promise<void>;
  execute(
    initial: Accounts,
    raw: Hex,
    revision: number,
  ): Promise<ClientOutput | "dropped">;
}

export async function nethermind(): Promise<ExecutionClient> {
  const digest = await probeClient();
  const system = await predeploys();
  return {
    digest,
    system,
    async check() {
      assert.equal(
        await clientDigest(),
        digest,
        "Client changed during session",
      );
    },
    async execute(initial, raw, revision) {
      try {
        return await transitionFromState(initial, [raw], undefined, revision);
      } catch (error) {
        // A failed spawn never handed a transaction to the CLI. A timeout,
        // unsuccessful client exit or missing result file is indeterminate.
        const cause = error as NodeJS.ErrnoException;
        if (cause.code === "EAGAIN" && cause.syscall?.startsWith("spawn"))
          return "dropped";
        throw error;
      }
    },
  };
}
