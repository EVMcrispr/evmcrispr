import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const root = await mkdtemp(resolve(tmpdir(), "frames-"));
const host = resolve(
  import.meta.dir,
  "../../../modules/frames/test/examples/hosts/cli.ts",
);
const { scripts } = JSON.parse(process.env.FRAMES_EXAMPLE!);
assert.equal(scripts.length, 2);
let dir: string, interrupt: boolean;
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
        FRAMES_INTERRUPT: interrupt ? "1" : "0",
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
  for (const scenario of [
    "lost acknowledgement",
    "success",
    "atomic rollback",
  ]) {
    interrupt = scenario === "lost acknowledgement";
    dir = await mkdtemp(resolve(root, "case-"));
    const i = Number(scenario === "atomic rollback");
    const script = scripts[i];
    const preview = await invoke(script, "run", "-");
    const digest = preview.err.match(/--approve-frame (0x[a-f0-9]{64})/)?.[1];
    assert(digest, "Missing CLI review digest");
    assert.equal(preview.code, 1);
    assert(!preview.err.includes("Frames accepted"));
    const result = await invoke(script, "run", "-", "--approve-frame", digest);
    assert.equal(result.code, interrupt ? 1 : i);
    if (interrupt) assert(result.err.includes("Cancelling"));
    assert.equal(result.err.includes("Frames accepted"), !interrupt);
    const context = result.err.match(/^Frame context (.+)$/m)?.[1];
    assert(context);
    assert(result.err.includes("Frames submitting"));
    const file = resolve(dir, "context.json");
    await Bun.write(file, context);
    const recovered = await invoke("", "frame-status", file);
    assert.equal(recovered.code, 0);
    assert.equal(
      await Bun.file(resolve(dir, "events")).text(),
      interrupt ? "sign\nsubmit\nread\n" : "sign\nsubmit\nread\nread\n",
    );
    for (const { err } of interrupt ? [recovered] : [result, recovered]) {
      assert(err.includes(`Frames included ${JSON.parse(context).txHash}`));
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
