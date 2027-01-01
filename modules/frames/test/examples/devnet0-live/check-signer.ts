import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { padHex } from "viem";
import { init, loadSigner, verify } from "./keys";

const dir = mkdtempSync(join(tmpdir(), "devnet0-keys-"));
try {
  const path = join(dir, "fresh");
  const funding = init(path);
  assert.match(funding, /^0x[0-9a-fA-F]{40}$/);
  assert.throws(() => init(path));
  const { signer } = loadSigner(path);
  const msg = padHex("0x0100000000", { size: 36 });
  const sig = await signer.sign(msg);
  assert(await verify(signer.publicKey, msg, sig));
  assert(
    !(await verify(
      signer.publicKey,
      padHex("0x0200000000", { size: 36 }),
      sig,
    )),
  );
  writeFileSync(join(path, "funding.address"), "0x01");
  assert.throws(() => loadSigner(path));
  writeFileSync(join(path, "funding.address"), funding);
  writeFileSync(join(path, "pq.public"), "0x01");
  assert.throws(() => loadSigner(path));
  console.log("Fresh disposable signer verified");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
