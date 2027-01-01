import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Hex, keccak256 } from "viem";
import type { Qualified } from "../../scripts/session/qualification";
import { hash } from "../../scripts/session/store";
import type {
  Accounts,
  Result,
  transitionFromState,
} from "../../scripts/session/transition";

const folder = join(import.meta.dir, "../fixtures/native-sessions");
export const fixtureReplay = process.env.EVMCRISPR_WALLET_MODE !== "live";
export const recording =
  !fixtureReplay && process.env.EVMCRISPR_RECORD_SESSION === "1";

export function capture(name: string, value: unknown) {
  assert(recording && !fixtureReplay);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, `${name}.json`),
    `${JSON.stringify(value, null, 2)}\n`,
  );
}
export async function read<T>(name: string): Promise<T> {
  const file = Bun.file(join(folder, `${name}.json`));
  assert(await file.exists(), `Missing local Frames fixture: ${name}`);
  return file.json();
}
export async function loadFixture(name: string): Promise<Qualified> {
  return read(name);
}

type Output = Awaited<ReturnType<typeof transitionFromState>>;
interface Recording {
  input: Hex;
  result: Result;
  changes: Record<string, Partial<Accounts[string]> | null>;
  trace: Output["trace"];
  output: Hex;
}
// Only materialize the changed fields. The digest covers all accounts,
// including bytecode, storage, and the exact signed transaction sequence.
export async function sample(
  name: string,
  initial: Accounts,
  raw: readonly Hex[],
  revision: number,
  execute: () => Promise<Output>,
  record = recording,
): Promise<Output> {
  const input = hash({ initial, raw: raw.map((x) => keccak256(x)), revision });
  if (record) {
    const { result, final, trace } = await execute();
    const changes: Recording["changes"] = {};
    for (const address of new Set([
      ...Object.keys(initial),
      ...Object.keys(final),
    ])) {
      const prev = initial[address],
        next = final[address];
      if (!next) {
        changes[address] = null;
        continue;
      }
      if (isDeepStrictEqual(prev, next)) continue;
      const fields = Object.entries(next).filter(
        ([field, value]) =>
          !isDeepStrictEqual(Reflect.get(prev ?? {}, field), value),
      );
      const removed = Object.keys(prev ?? {})
        .filter((key) => !(key in next))
        .map((key) => [key, null]);
      changes[address] = Object.fromEntries([...fields, ...removed]);
    }
    const steps = trace.flatMap(({ pc, opName }, i) =>
      pc === 0 && opName === "CALLVALUE"
        ? trace.slice(i, i + 11).map(({ pc, opName }) => ({ pc, opName }))
        : [],
    );
    const receipts = result.receipts.map(
      ({ transactionHash, gasUsed, status, logs }) => ({
        transactionHash,
        gasUsed,
        status,
        logs: logs.map(({ address, topics, data }) => ({
          address,
          topics,
          data,
        })),
      }),
    );
    capture(name, {
      input,
      result: { receipts, rejected: result.rejected },
      changes,
      trace: steps,
      output: hash(final),
    });
    return { result, final, trace };
  }
  const entry = await read<Recording>(name);
  assert.equal(entry.input, input, `Changed input for fixture ${name}`);
  const final = structuredClone(initial);
  for (const [address, fields] of Object.entries(entry.changes)) {
    if (!fields) {
      delete final[address];
      continue;
    }
    const target = (final[address] ??= { balance: "0x0" });
    for (const [key, value] of Object.entries(fields)) {
      if (value === null) Reflect.deleteProperty(target, key);
      else Reflect.set(target, key, value);
    }
  }
  assert.equal(hash(final), entry.output, `Changed output for fixture ${name}`);
  return { final, result: entry.result, trace: entry.trace };
}

import type { ExecutionClient } from "../../scripts/session/transition";
export function nameOf(profile: string, revision: number, raw: Hex) {
  return `session-${profile}-${revision}-${keccak256(raw).slice(2, 14)}`;
}
// Test-only injection. This deliberately has no fallback to a real client.
export async function playback(qualified: Qualified): Promise<ExecutionClient> {
  return {
    digest: qualified.evidence.client,
    system: await read<Accounts>("system"),
    async check() {},
    async execute(initial, raw, revision) {
      return sample(
        nameOf(qualified.seed.profile, revision, raw),
        initial,
        [raw],
        revision,
        async () => {
          throw Error("Fixtures cannot launch a client");
        },
        false,
      );
    },
  };
}
