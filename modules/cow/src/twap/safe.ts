import type { Action } from "@evmcrispr/sdk";
import { ErrorException, rethrowUnanswered } from "@evmcrispr/sdk";
import {
  type Allowance,
  type AllowanceChoice,
  buildApprovalActions,
  releaseAllowance,
  reserveAllowance,
  type SmartAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex, PublicClient } from "viem";
import {
  ContractFunctionExecutionError,
  encodeFunctionData,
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
 * relayer's allowance as `--allowance` says.
 */
export async function prepareOwnSafe(
  module: Cow,
  safe: Address,
  token: Address,
  total: SmartAmount,
  allowance: AllowanceChoice,
): Promise<Action[]> {
  const client = await module.getClient();
  const block = await client.getBlock();
  const blockNumber = block.number;
  const [fallback, domain] = await Promise.all([
    client.getStorageAt({ address: safe, slot: FALLBACK_SLOT, blockNumber }),
    client.readContract({
      address: COMPOSABLE_COW,
      abi: cowAbi,
      functionName: "domainSeparator",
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
  if (allowance !== "keep")
    calls.push(
      ...(await buildApprovalActions(
        module,
        token,
        safe,
        COW_VAULT_RELAYER,
        total,
        allowance,
      )),
    );
  return calls;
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
