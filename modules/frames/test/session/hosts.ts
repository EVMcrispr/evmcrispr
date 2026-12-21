// Fixed cross-host scenario. The CLI and real browser share the same four
// recorded state transitions. Anvil serves reads. Nethermind stays offline.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch } from "../../scripts/session/launch";
import { openSession } from "../../scripts/session/operator";
import { loadFixture, playback } from "./samples";

const dir = mkdtempSync(join(tmpdir(), "frames-hosts-"));
const root = resolve(import.meta.dir, "../../../..");
const terminal = join(root, "apps/evmcrispr-terminal");
const adapter = join(dir, "adapter.mjs");
const fixture = await loadFixture("kernel");
const session = await openSession(":memory:", fixture, await playback(fixture));
const stop = launch(session, dir, 0, "http://127.0.0.1:4174");

async function cli(rollback: boolean) {
  const src = `load accounts
accounts:tx ${fixture.seed.account} --via frames --max-fee 10000000000000000 (
 send 0x000000000000000000000000000000000000beef --value 7
 send 0x000000000000000000000000000000000000dead --value ${rollback ? 13 : 12}
)`;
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
  const before = session.info();
  const review = await run();
  const digest = review.text.match(/--approve-frame (0x[a-f0-9]{64})/)?.[1];
  assert(digest, review.text);
  assert.deepEqual(session.info(), before);
  const result = await run("--approve-frame", digest);
  assert.equal(result.code, rollback ? 1 : 0, result.text);
  assert(
    result.text.includes(
      `Client receipt · ${rollback ? "reverted" : "success"}`,
    ),
    result.text,
  );
  assert.equal(session.info().revision, before.revision + 1);
  console.log(
    "CLI fixture receipt",
    session.info().revision,
    rollback ? "reverted" : "success",
  );
}
try {
  await cli(false);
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
        FRAMES_NATIVE_ADAPTER: adapter,
        FRAMES_NATIVE_CASE: "shared",
      },
    },
  );
  assert.equal(await child.exited, 0);
  assert.equal(session.info().revision, 3);
  await cli(true);
  assert.equal(session.info().revision, 4);
  assert.equal(session.info().nonce, "5");
  for (const [to, expected] of [
    ["beef", 14n],
    ["dead", 24n],
  ] as const) {
    const balance = await session.read("eth_getBalance", [
      `0x${to.padStart(40, "0")}`,
      "latest",
    ]);
    assert.equal(BigInt(String(balance)), expected);
  }
} finally {
  await stop();
  rmSync(dir, { recursive: true, force: true });
}
