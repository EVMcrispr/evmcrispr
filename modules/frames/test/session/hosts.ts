// Anvil serves reads. Playback requires the exact recorded signed bytes and
// allocation at each step. Nethermind stays offline.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch } from "../../scripts/session/launch";
import { openSession, type Session } from "../../scripts/session/operator";
import { type Authority, authorities, payment, profiles } from "./host-cases";
import { loadFixture, playback } from "./samples";

const dir = mkdtempSync(join(tmpdir(), "frames-hosts-"));
const root = resolve(import.meta.dir, "../../../..");
const terminal = join(root, "apps/evmcrispr-terminal");

async function start(name: string, folder: string) {
  mkdirSync(folder, { recursive: true });
  const fixture = await loadFixture(name);
  const session = await openSession(
    ":memory:",
    fixture,
    await playback(fixture),
  );
  const stop = launch(session, folder, 0, "http://127.0.0.1:4174");
  return { session, stop, adapter: join(folder, "adapter.mjs") };
}

async function cli(
  { session, adapter }: Awaited<ReturnType<typeof start>>,
  authority: Authority,
  rollback: boolean,
) {
  const before = session.info();
  const src = payment(before, authority, rollback);
  async function run(...args: string[]) {
    const child = Bun.spawn(
      [
        "node",
        join(root, "packages/cli/dist/bin.js"),
        "run",
        "-",
        "--experimental",
        "--frames-host",
        adapter,
        ...args,
      ],
      { stdin: new Blob([src]), stdout: "ignore", stderr: "pipe" },
    );
    const text = await new Response(child.stderr).text();
    return { text, code: await child.exited };
  }
  const review = await run();
  const digest = review.text.match(/--approve-frame (0x[a-f0-9]{64})/)?.[1];
  assert(digest, review.text);
  assert.equal(review.code, 1, review.text);
  if (rollback && before.profile === "protected")
    assert.match(review.text, /0x0000000000000000000000000000000000009992/);
  const outcome = rollback ? "reverted" : "success";
  assert(review.text.includes(`Unsigned rehearsal · ${outcome}`), review.text);
  if (rollback) assert.match(review.text, /rollback.*charges gas/i);
  assert.deepEqual(session.info(), before);
  const result = await run("--approve-frame", digest);
  assert.equal(result.code, rollback ? 1 : 0, result.text);
  const context = result.text.match(/Frame context (\{.*\})/)?.[1];
  assert(context, result.text);
  const receipt = session.lookup(JSON.parse(context));
  assert(receipt, result.text);
  assert.equal(receipt.status, outcome);
  assert(
    result.text.includes(`included ${receipt.context.txHash}`),
    result.text,
  );
  assert(
    result.text.includes(
      `Client receipt · ${outcome} · gas ${receipt.gasUsed} · charged ${receipt.fee} wei · revision ${before.revision + 1}`,
    ),
    result.text,
  );
  const after = session.info();
  assert.equal(after.revision, before.revision + 1);
  assert.equal(BigInt(after.nonce), BigInt(before.nonce) + 1n);
  assert.equal(
    BigInt(before.balance) - BigInt(after.balance),
    BigInt(receipt.fee) + (rollback ? 0n : 19n),
  );
  console.log("CLI fixture receipt", before.profile, authority, outcome);
  return receipt;
}

async function checkState(session: Session, payments: bigint) {
  assert.equal(session.info().revision, Number(payments * 2n));
  assert.equal(session.info().nonce, String(1n + payments * 2n));
  for (const [to, expected] of [
    ["beef", 7n * payments],
    ["dead", 12n * payments],
    ["9992", 0n],
  ] as const) {
    const balance = await session.read("eth_getBalance", [
      `0x${to.padStart(40, "0")}`,
      "latest",
    ]);
    assert.equal(BigInt(String(balance)), expected);
  }
}

// Each new profile has one recording per authority and outcome. Give
// each host a fresh copy and compare the resulting receipts and balances.
const stops: (() => Promise<void>)[] = [];
try {
  const kernel = await start("kernel", dir);
  stops.push(kernel.stop);
  await cli(kernel, "owners", false);
  const comparisons = [];
  for (const profile of profiles) {
    const command = await start(profile, join(dir, "cli", profile));
    const routes = authorities(profile);
    const receipts = [];
    let balance: string;
    try {
      for (const authority of routes) {
        receipts.push(await cli(command, authority, false));
        receipts.push(await cli(command, authority, true));
      }
      await checkState(command.session, BigInt(routes.length));
      balance = command.session.info().balance;
    } finally {
      await command.stop();
    }
    const browser = await start(profile, join(dir, profile));
    stops.push(browser.stop);
    comparisons.push({ session: browser.session, receipts, balance });
  }
  const child = Bun.spawn(
    [
      "bun",
      "--no-env-file",
      "run",
      "test:e2e",
      "native-frames.spec.ts",
      "--workers=1",
    ],
    {
      cwd: terminal,
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        VITE_PUBLIC_EXPERIMENTAL: "true",
        EVMCRISPR_FRAMES_HOST: join(
          root,
          "modules/frames/scripts/session/terminal.mjs",
        ),
        FRAMES_NATIVE_ADAPTER: kernel.adapter,
        FRAMES_NATIVE_CASE: "matrix",
      },
    },
  );
  assert.equal(await child.exited, 0);
  assert.equal(kernel.session.info().revision, 3);
  await cli(kernel, "owners", true);
  await checkState(kernel.session, 2n);
  for (const { session, receipts, balance } of comparisons) {
    const { profile, sessionId } = session.info();
    await checkState(session, BigInt(authorities(profile).length));
    assert.equal(session.info().balance, balance);
    for (const receipt of receipts) {
      const context = { ...receipt.context, sessionId };
      assert.deepEqual(session.lookup(context), { ...receipt, context });
    }
  }
} finally {
  await Promise.all(stops.map((stop) => stop()));
  rmSync(dir, { recursive: true, force: true });
}
