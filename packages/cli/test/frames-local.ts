import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const root = await mkdtemp(resolve(tmpdir(), "frames-"));
const host = resolve(
  import.meta.dir,
  "../../../modules/frames/test/examples/hosts/cli.ts",
);
const { scripts, config } = JSON.parse(process.env.FRAMES_EXAMPLE!);
assert.equal(scripts.length, 2);
let dir: string, scenario: string;
async function invoke(script: string, ...args: string[]) {
  const child = Bun.spawn(
    [
      "bun",
      "--no-env-file",
      "dist/bin.js",
      ...args,
      "--experimental",
      "--frames-host",
      host,
    ],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        FRAMES_RECEIPTS: dir,
        FRAMES_SCENARIO: scenario,
      },
    },
  );
  child.stdin.write(script);
  child.stdin.end();
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr)
      .arrayBuffer()
      .then((bytes) => new TextDecoder().decode(bytes)),
  ]);
  assert.equal(out, "");
  return { code, err };
}
try {
  for (scenario of [
    "cancel",
    "confirmed drop",
    "lost acknowledgement",
    "success",
    "atomic rollback",
  ]) {
    const retry = scenario === "confirmed drop";
    const interrupt = scenario === "lost acknowledgement";
    dir = await mkdtemp(resolve(root, "case-"));
    const i = Number(scenario === "atomic rollback");
    const script = scripts[i];
    const preview = await invoke(script, "run", "-");
    const digest = preview.err.match(/--approve-frame (0x[a-f0-9]{64})/)?.[1];
    assert(digest, `Missing CLI review digest: ${preview.err}`);
    if (config.format) {
      assert.match(preview.err, /signing hash/i);
      assert(!preview.err.includes("txHash"));
    }
    assert.match(preview.err, /simulated/i);
    if (i) assert.match(preview.err, /revert expected/i);
    assert.equal(preview.code, 1);
    assert(!preview.err.includes("Frames accepted"));
    const result = await invoke(script, "run", "-", "--approve-frame", digest);
    if (scenario === "cancel") {
      assert.equal(result.code, 1);
      assert(result.err.includes("Cancelling"));
      assert(result.err.includes("Review digest"));
      assert(!result.err.includes("Frames submitting"));
      assert(!(await Bun.file(resolve(dir, "events")).exists()));
      console.log("Simulated local CLI cancelled before signing");
      continue;
    }
    assert.equal(result.code, interrupt ? 1 : i);
    if (interrupt) assert(result.err.includes("Cancelling"));
    assert.equal(result.err.includes("Frames accepted"), !interrupt);
    const context = result.err.match(/^Frame context (.+)$/m)?.[1];
    assert(context, result.err);
    if (config.format) {
      assert.deepEqual(Object.keys(JSON.parse(context)).sort(), [
        "chainId",
        "format",
        "genesisHash",
        "payer",
        "txHash",
      ]);
    }
    assert.equal(result.err.includes("Frames dropped"), retry);
    assert(result.err.includes("Frames submitting"));
    const file = resolve(dir, "context.json");
    await Bun.write(file, context);
    const recovered = await invoke("", "frame-status", file);
    assert.equal(recovered.code, 0);
    assert.equal(
      await Bun.file(resolve(dir, "events")).text(),
      "sign\nsubmit\n" +
        (retry ? "read\nsubmit\n" : "") +
        (interrupt ? "" : "read\n") +
        "read\n",
    );
    for (const { err } of interrupt ? [recovered] : [result, recovered]) {
      assert(
        err.includes(`Simulated Frames included ${JSON.parse(context).txHash}`),
      );
      assert.deepEqual(
        err.split("\n").filter((line) => /^Frame \d+ \S+ \S+$/.test(line)),
        [
          "Frame 1 - committed",
          "Frame 2 - committed",
          i ? "Frame 3 - rolled-back" : "Frame 3 - committed",
          i ? "Frame 4 - reverted" : "Frame 4 - committed",
        ],
      );
    }
    console.log("Simulated local CLI receipt and recovery passed", scenario);
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
