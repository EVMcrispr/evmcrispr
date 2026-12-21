import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LeanSphincsSigner } from "@evmcrispr/viem-frames";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

function python(input: object, dir = "") {
  const py = process.env.EELS_PYTHON;
  if (!py) throw Error("Set EELS_PYTHON to the pinned Python interpreter");
  return JSON.parse(
    execFileSync(py, ["-I", join(import.meta.dir, "keys.py"), dir], {
      input: JSON.stringify(input),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "ignore"],
    }),
  );
}
export const verify: LeanSphincsSigner["verify"] = async (
  key,
  message,
  signature,
) => python({ op: "verify", key, message, signature }) === true;

function signerFor(dir: string): LeanSphincsSigner {
  const info = lstatSync(dir);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0)
    throw Error("Expected private test directory");
  for (const name of ["funding.key", "pq.seed"]) {
    const stat = lstatSync(join(dir, name));
    if (!stat.isFile() || (stat.mode & 0o077) !== 0)
      throw Error("Expected private test key");
  }
  return {
    publicKey: python({ op: "key" }, dir),
    sign: async (message) => python({ op: "sign", message }, dir),
    verify,
  };
}

export function loadSigner(dir: string) {
  const signer = signerFor(dir);
  const payer = payerFor(dir);
  if (
    readFileSync(join(dir, "funding.address"), "utf8").trim() !==
      payer.address ||
    readFileSync(join(dir, "pq.public"), "utf8").trim() !== signer.publicKey
  )
    throw Error("Disposable test identities changed");
  return { signer, payer };
}

function payerFor(dir: string) {
  const key = readFileSync(join(dir, "funding.key"), "utf8");
  if (!/^0x[0-9a-f]{64}$/.test(key))
    throw Error("Expected disposable funding key");
  return privateKeyToAccount(key as Hex);
}

export function init(dir: string) {
  mkdirSync(dir, { mode: 0o700 });
  const settings = { mode: 0o600, flag: "wx" };
  writeFileSync(join(dir, "funding.key"), generatePrivateKey(), settings);
  writeFileSync(join(dir, "pq.seed"), randomBytes(32), settings);
  const signer = signerFor(dir);
  const payer = payerFor(dir);
  writeFileSync(join(dir, "funding.address"), payer.address, settings);
  writeFileSync(join(dir, "pq.public"), signer.publicKey, settings);
  return payer.address;
}
