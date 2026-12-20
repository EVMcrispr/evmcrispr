import { shake256 } from "@noble/hashes/sha3";
import {
  bytesToHex,
  concatHex,
  type Hex,
  hexToBytes,
  keccak256,
  numberToHex,
  size,
  sliceHex,
  toRlp,
} from "viem";
import {
  decodeProofFrameTransaction,
  encodeFrameEnvelope,
  integer,
} from "./proof-frames";

const specCommit = "4cebdca7c381465dfe83f761be46786e8c63489c";
const source = `https://github.com/soispoke/EIPs/blob/${specCommit}`;

/** An offline EIP-8141 draft, without a verified deployment. */
export const devnet1Draft = Object.freeze({
  id: `hegota-devnet-1-draft-${specCommit}`,
  specCommit,
  spec: `${source}/EIPS/eip-8141.md`,
  vectors: `${source}/assets/eip-8141/transaction-hash-vectors.json`,
  vectorsSha256:
    "2bd2aa6e3eb9b80fc72bee3c1abace789221ba64cc7f680c9d0453fdc2bf6f80",
  mixedSignatures: `${source}/assets/eip-8141/mixed-signatures.json`,
  mixedSignaturesSha256:
    "1b1211edb7a56706ffd215833f88830d28b9847d7f381cade7a4a096d22cc4d1",
} as const);

/** Hash a complete canonical type-0x06 transaction without verifying its proofs. */
export function hashDevnet1Transaction(raw: Hex) {
  const tx = decodeProofFrameTransaction(raw);
  const claims: { prefix: Hex; message: Hex; proof: Hex }[] = [];
  const signingPreimage = encodeFrameEnvelope({
    ...tx,
    frames: tx.frames.map((frame) => {
      if (frame.mode !== 3) return frame;
      const { key, message, proof } = frame;
      const prefix = concatHex([
        numberToHex(size(key), { size: 1 }),
        numberToHex(size(message), { size: 1 }),
        key,
      ]);
      claims.push({ prefix, message, proof });
      // Only the proof data changes. Keep the original message in the signing copy.
      const data: [Hex, Hex] = [
        concatHex([prefix, message]),
        integer(BigInt(size(proof))),
      ];
      return { ...frame, data };
    }),
  });
  const wideSigHash = bytesToHex(
    shake256(hexToBytes(signingPreimage), { dkLen: 40 }),
  );
  const sigHash = sliceHex(wideSigHash, 0, 32);
  const resolvedClaims = claims.map(({ prefix, message }) => {
    const length = size(message);
    const marker = (length === 32 || length === 40) && /^0x0+$/.test(message);
    return concatHex([
      prefix,
      marker ? sliceHex(wideSigHash, 0, length) : message,
    ]);
  });
  const proofDigests = claims.map(({ proof }) => keccak256(proof));
  const witnessHash = keccak256(
    proofDigests.length ? concatHex(proofDigests) : "0x",
  );
  const txHash = keccak256(concatHex(["0x06", toRlp([sigHash, witnessHash])]));
  return {
    profileId: devnet1Draft.id,
    signingPreimage,
    sigHash,
    wideSigHash,
    resolvedClaims,
    proofDigests,
    witnessHash,
    txHash,
  };
}
