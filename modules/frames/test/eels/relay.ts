import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex } from "viem";
import type { ThresholdReview } from "../../src";

type Signed = { raw: Hex; hash: Hex };

export function checkRelay(
  review: ThresholdReview,
  signed: Signed,
  positive: Signed,
) {
  const dir = mkdtempSync(join(tmpdir(), "frames-filter-"));
  try {
    // Reference the existing Evm build. No client rebuild or additional packages.
    execFileSync(
      "dotnet",
      [
        "build",
        join(import.meta.dir, "relay", "Relay.csproj"),
        "--artifacts-path",
        dir,
        "-c",
        "Release",
        "--disable-build-servers",
        "-p:NuGetAudit=false",
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const lines = execFileSync(
      "dotnet",
      [join(dir, "bin", "Relay", "release", "Nethermind.TxPool.Test.dll")],
      { input: [signed.raw, positive.raw].join("\n"), encoding: "utf8" },
    )
      .trim()
      .split("\n");
    const [relay, control] = lines.map((line) => JSON.parse(line));
    assert.deepEqual(relay, {
      hash: signed.hash,
      work: 1027500,
      limit: 300000,
      reason: "FrameTxVerifyGasTooHigh",
    });
    assert.equal(relay.reason, review.relay.expected);
    assert.equal(BigInt(relay.work), review.relay.work);
    assert.equal(BigInt(relay.limit), review.relay.limit);
    assert.deepEqual(control, {
      hash: positive.hash,
      work: 99100,
      limit: 300000,
      reason: "Accepted",
    });
    return { relay, control };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
