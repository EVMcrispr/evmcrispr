import { existsSync, readFileSync, realpathSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  resolve,
  sep,
} from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  hashDevnet0Transaction,
  verifyDevnet0Signatures,
} from "@evmcrispr/viem-frames";
import { createPublicClient, type Hex, http } from "viem";
import { devnet0FrameAccount } from "../../../src";
import { maximumSpend, reviewBatch } from "./batch";
import { init, loadSigner, verify } from "./keys";
import { readIncluded, submitBatch } from "./live";
import { ensureDeployment } from "./setup";

const rpc = createPublicClient({
  cacheTime: 0,
  ccipRead: false,
  pollingInterval: 4000,
  transport: http("https://rpc.hegota-devnet-0.ethpandaops.io/", {
    retryCount: 0,
    timeout: 18000,
    fetchOptions: { redirect: "error" },
  }),
});

function usage(): never {
  console.error(
    "Usage: devnet0 --init DIR | --preview DIR | --send DIR REVIEW_HASH | --status TX_HASH",
  );
  process.exit(1);
}

function hash(value: string): Hex {
  if (!/^0x[0-9a-f]{64}$/.test(value)) usage();
  return value as Hex;
}

function pending(id: Hex) {
  console.log("No receipt yet. Check --status", id);
  process.exitCode = 2;
}
let stage = "input checks";
async function status(id: Hex, approved?: Hex) {
  stage = "checking the receipt and canonical block";
  const result = await readIncluded(rpc, id);
  if (!result) return false;
  const { tx, blockNumber, blockHash, gasUsed, frames } = result;
  if (approved && hashDevnet0Transaction(tx).sigHash !== approved)
    throw Error("Review changed");
  stage = "verifying the included signature";
  await verifyDevnet0Signatures(tx, verify);
  console.log({
    id,
    blockNumber,
    blockHash,
    gasUsed,
    account: tx.sender,
    frames: frames.map((f) => f.outcome),
  });
  if (frames.some((f) => f.outcome !== "committed")) process.exitCode = 1;
  return true;
}

async function main() {
  const [mode, arg, digest, ...extra] = process.argv.slice(2);
  if (!arg || extra.length) usage();
  if (mode === "--status" && digest === undefined) {
    if (!(await status(hash(arg)))) pending(hash(arg));
    return;
  }
  if (
    !["--init", "--preview", "--send"].includes(mode) ||
    !isAbsolute(arg) ||
    (mode === "--send") !== (digest !== undefined)
  )
    usage();
  const clean = normalize(arg);
  const dir = join(realpathSync(dirname(clean)), basename(clean));
  const root = resolve(import.meta.dir, "../../../../..");
  if (dir === root || dir.startsWith(root + sep)) usage();
  if (mode === "--init") {
    console.log("Fund this fresh Devnet 0 test address only", init(dir));
    return;
  }
  stage = "checking disposable key files";
  const { signer, payer } = loadSigner(dir);
  const { account, validator, factory } = devnet0FrameAccount({
    publicKey: signer.publicKey,
  });
  const review = await reviewBatch(signer.publicKey, payer.address);
  console.log({
    network: "hegota-devnet-0",
    payer: payer.address,
    account,
    validator,
    factory,
    maximumSpendWei: maximumSpend(),
    reviewHash: review.sigHash,
    request: review.request,
  });
  if (mode === "--preview") return;
  stage = "checking the approved review";
  if (hash(digest) !== review.sigHash) throw Error("Approval mismatch");
  const path = join(dir, "frames.hash");
  if (existsSync(path)) {
    const id = hash(readFileSync(path, "utf8"));
    console.log("Already attempted, checking status only", id);
    if (!(await status(id, review.sigHash))) pending(id);
    return;
  }
  stage = "checking network, funding and deployment";
  await ensureDeployment(rpc, dir, payer, signer.publicKey);
  stage = "signing and submitting the batch";
  const id = await submitBatch(rpc, dir, payer.address, signer, review.sigHash);
  console.log("RPC accepted", id);
  for (let i = 0; i < 20; i++) {
    if (await status(id, review.sigHash)) return;
    await delay(5000);
  }
  pending(id);
}
try {
  await main();
} catch {
  // RPC and signer errors may include full transactions or private files.
  console.error(
    `Devnet 0 stopped while ${stage}. Check the saved .hash files. Use --status for a recorded Frame.`,
  );
  process.exitCode = 1;
}
