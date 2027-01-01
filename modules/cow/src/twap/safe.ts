import type { Action } from "@evmcrispr/sdk";
import {
  ErrorException,
  type Phrase,
  phrase,
  rethrowUnanswered,
  tokenAmountFormatter,
  tokenLabel,
} from "@evmcrispr/sdk";
import {
  type Allowance,
  buildApprovalActions,
  releaseAllowance,
  reserveAllowance,
  reservedAllowance,
  type SmartAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex, PublicClient } from "viem";
import {
  ContractFunctionExecutionError,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  sliceHex,
  stringToHex,
  zeroAddress,
  zeroHash,
} from "viem";
import type Cow from "..";
import { COW_VAULT_RELAYER } from "../order/api";
import { COMPOSABLE_COW, COW_FALLBACK, cowAbi, decodeSchedule } from "./cow";
import type { TwapReference } from "./types";

const FALLBACK_SLOT = keccak256(
  stringToHex("fallback_manager.handler.address"),
);

const safeAbi = parseAbi([
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function setDomainVerifier(bytes32 domainSeparator, address verifier)",
  "function domainVerifiers(address safe, bytes32 domainSeparator) view returns (address)",
  "function setFallbackHandler(address handler)",
]);

const storageAddress = (value: Hex | undefined): Address =>
  getAddress(sliceHex(value ?? zeroHash, 12));

/** Whether `address` is a Safe: it has code and answers the owner reads
 * every Safe version has. An Aragon Agent or a timelock does not. */
export async function isSafeAccount(
  client: PublicClient,
  address: Address,
): Promise<boolean> {
  const code = await client.getCode({ address });
  if (!code || code === "0x") return false;
  try {
    await Promise.all([
      client.readContract({
        address,
        abi: safeAbi,
        functionName: "getOwners",
      }),
      client.readContract({
        address,
        abi: safeAbi,
        functionName: "getThreshold",
      }),
    ]);
    return true;
  } catch (err) {
    rethrowUnanswered(err);
    if (err instanceof ContractFunctionExecutionError) return false;
    throw err;
  }
}

/**
 * What a Safe needs before it can own a TWAP itself: CoW's
 * ExtensibleFallbackHandler, which answers the order signatures, with
 * ComposableCoW as the verifier of CoW's domain; then, unless the vault
 * relayer's allowance already covers it, an approve of exactly what this
 * run's orders of the Safe sell.
 */
export async function prepareOwnSafe(
  module: Cow,
  safe: Address,
  token: Address,
  total: SmartAmount,
): Promise<{
  calls: Action[];
  /** What another order of the Safe loses with these calls. */
  replaced?: Phrase;
}> {
  const client = await module.getClient();
  const block = await client.getBlock();
  const blockNumber = block.number;
  const [fallback, domain, allowance] = await Promise.all([
    client.getStorageAt({ address: safe, slot: FALLBACK_SLOT, blockNumber }),
    client.readContract({
      address: COMPOSABLE_COW,
      abi: cowAbi,
      functionName: "domainSeparator",
      blockNumber,
    }),
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [safe, COW_VAULT_RELAYER],
      blockNumber,
    }),
  ]);
  const calls: Action[] = [];
  const handler = storageAddress(fallback);
  const extensible = isAddressEqual(handler, COW_FALLBACK);
  const verifier = extensible
    ? await client.readContract({
        address: COW_FALLBACK,
        abi: safeAbi,
        functionName: "domainVerifiers",
        args: [safe, domain],
        blockNumber,
      })
    : zeroAddress;
  if (
    !isAddressEqual(verifier, zeroAddress) &&
    !isAddressEqual(verifier, COMPOSABLE_COW)
  )
    throw new ErrorException(
      `Safe ${safe} verifies CoW signatures with ${verifier}, not ComposableCoW; a TWAP would replace it`,
    );
  if (!extensible) {
    calls.push({
      to: safe,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "setFallbackHandler",
        args: [COW_FALLBACK],
      }),
    });
  }
  if (isAddressEqual(verifier, zeroAddress))
    calls.push({
      to: safe,
      data: encodeFunctionData({
        abi: safeAbi,
        functionName: "setDomainVerifier",
        args: [domain, COMPOSABLE_COW],
      }),
    });
  // The relayer's allowance is shared by every CoW order of the Safe. As
  // CoW Swap does, one that covers what this run's orders sell is left
  // alone, and a short one is set to exactly that, not raised on top of
  // what was there: a leftover allowance is not kept alive by every order.
  const relayer = { token, owner: safe, spender: COW_VAULT_RELAYER };
  const reserved = await reservedAllowance(module, relayer);
  const approvals = await buildApprovalActions(
    module,
    token,
    safe,
    COW_VAULT_RELAYER,
    total,
  );
  calls.push(...approvals);
  // What the chain allowed beyond this run's orders, which may belong to
  // an order of the Safe this script does not know.
  // A smart block has the approval always, and skips it when the allowance
  // covers the order.
  const needed = typeof total === "bigint" ? reserved + total : undefined;
  if (allowance <= reserved || (needed !== undefined && allowance >= needed))
    return { calls };
  const fmt = await tokenAmountFormatter(module, token);
  if (needed === undefined)
    return {
      calls,
      replaced: phrase(
        "$safe allowed CoW's vault relayer $allowed. If this TWAP needs more, that allowance is set to what this script's orders sell, so another CoW order of the Safe selling $symbol may no longer fill.",
        {
          safe,
          allowed: fmt(allowance),
          symbol: await tokenLabel(module, token),
        },
      ),
    };
  return {
    calls,
    replaced: phrase(
      "$safe allowed CoW's vault relayer $allowed; this TWAP sets that allowance to $needed, so another CoW order of the Safe selling $symbol may no longer fill.",
      {
        safe,
        allowed: fmt(allowance),
        needed: fmt(needed),
        symbol: await tokenLabel(module, token),
      },
    ),
  };
}

/** What `order` may spend, by the allowance it takes it from. */
const spending = ({ owner, params }: TwapReference) => {
  const { sellToken, partSellAmount, n, t0, t } = decodeSchedule(params);
  return {
    // Without a start of its own it starts when it is registered.
    until: t0 ? t0 + n * t : undefined,
    allowance: { token: sellToken, owner, spender: COW_VAULT_RELAYER },
    total: partSellAmount * n,
  };
};

/** A registered order leaves the allowance untouched until it sells. */
export async function reserveTwap(module: Cow, order: TwapReference) {
  const { allowance, total, until } = spending(order);
  await reserveAllowance(module, allowance, order.orderHash, total, until);
}

/** Until its receipt, what an order sells is not known: nothing else may be
 *  sold of its token. Gives what ends that. */
export async function reserveUnknown(
  module: Cow,
  allowance: Allowance,
  salt: Hex,
): Promise<() => Promise<void>> {
  const id = `live:${salt}`;
  await reserveAllowance(module, allowance, id);
  return () => releaseAllowance(module, allowance, id);
}

export const releaseTwap = (module: Cow, order: TwapReference) =>
  releaseAllowance(module, spending(order).allowance, order.orderHash);
