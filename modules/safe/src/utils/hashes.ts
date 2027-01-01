import { ErrorException } from "@evmcrispr/sdk";
import type { Address } from "viem";
import {
  concatHex,
  hashDomain,
  hashMessage,
  hashStruct,
  hashTypedData,
  keccak256,
} from "viem";
import { parseSafeJson } from "./offline";
import type { SafeTx } from "./safeTx";
import { getSafeDomain, SAFE_DOMAIN_TYPE, SAFE_TX_TYPE } from "./safeTx";

/** EIP-712 SafeMessage type used by the CompatibilityFallbackHandler. */
export const SAFE_MESSAGE_TYPE = [{ name: "message", type: "bytes" }] as const;

export interface SafeTxHashes {
  /** EIP-712 domain separator of the Safe. */
  domainHash: `0x${string}`;
  /** EIP-712 struct hash of the SafeTx (what Safe docs call "message hash"). */
  messageHash: `0x${string}`;
  safeTxHash: `0x${string}`;
}

export interface SafeMessageHashes {
  domainHash: `0x${string}`;
  messageHash: `0x${string}`;
  safeMessageHash: `0x${string}`;
}

const getDomainHash = (chainId: number, safe: Address): `0x${string}` =>
  hashDomain({
    domain: getSafeDomain(chainId, safe),
    types: { EIP712Domain: SAFE_DOMAIN_TYPE },
  });

/**
 * The three EIP-712 hashes a signer can cross-check against a hardware
 * wallet screen: domain hash, SafeTx struct hash and the final safeTxHash
 * (keccak256(0x1901 ‖ domain ‖ struct), equal to hashSafeTx's output).
 */
export const getSafeTxHashes = (
  chainId: number,
  safe: Address,
  tx: SafeTx,
): SafeTxHashes => {
  const domainHash = getDomainHash(chainId, safe);
  const messageHash = hashStruct({
    data: { ...tx },
    primaryType: "SafeTx",
    types: { SafeTx: SAFE_TX_TYPE },
  });
  return {
    domainHash,
    messageHash,
    safeTxHash: keccak256(concatHex(["0x1901", domainHash, messageHash])),
  };
};

export const looksLikeTypedData = (
  value: unknown,
): value is Record<string, any> =>
  typeof value === "object" &&
  value !== null &&
  "types" in value &&
  "message" in value;

/**
 * EIP-712 hashes of an off-chain Safe message. `message` is either a plain
 * string (hashed per EIP-191) or an EIP-712 typed-data JSON document; the
 * 32-byte result is wrapped in SafeMessage(bytes) exactly like the
 * CompatibilityFallbackHandler's getMessageHash.
 */
export const getSafeMessageHashes = (
  chainId: number,
  safe: Address,
  message: string,
): SafeMessageHashes & {
  innerHash: `0x${string}`;
  kind: "eip191" | "eip712";
} => {
  let innerHash: `0x${string}`;
  let kind: "eip191" | "eip712" = "eip191";
  const trimmed = message.trim();
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = parseSafeJson(trimmed);
    } catch (e) {
      if (e instanceof ErrorException) throw e;
      throw new ErrorException(
        `message looks like JSON but could not be parsed: ${(e as Error).message}`,
      );
    }
    if (!looksLikeTypedData(parsed)) {
      throw new ErrorException(
        "typed-data message must be a JSON document with `types` and `message` fields",
      );
    }
    innerHash = hashTypedData(parsed as any);
    kind = "eip712";
  } else {
    innerHash = hashMessage(message);
  }

  const domainHash = getDomainHash(chainId, safe);
  const messageHash = hashStruct({
    data: { message: innerHash },
    primaryType: "SafeMessage",
    types: { SafeMessage: SAFE_MESSAGE_TYPE },
  });
  return {
    domainHash,
    messageHash,
    safeMessageHash: keccak256(concatHex(["0x1901", domainHash, messageHash])),
    innerHash,
    kind,
  };
};
