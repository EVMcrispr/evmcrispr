import type { TransactionAction } from "@evmcrispr/sdk";
import {
  ErrorException,
  type Phrase,
  phrase,
  rethrowUnanswered,
  tokenAmountFormatter,
  tokenLabel,
} from "@evmcrispr/sdk";
import { approvalNeedsReset } from "@evmcrispr/sdk/onchain";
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
import { COMPOSABLE_COW, COW_FALLBACK, cowAbi } from "./cow";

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
 * run's orders of the Safe sell. Calls already planned in this run are not
 * repeated; `commit` records these once the order's actions are final.
 */
export async function prepareOwnSafe(
  module: Cow,
  safe: Address,
  token: Address,
  total: bigint,
): Promise<{
  calls: TransactionAction[];
  commit: () => void;
  /** What another order of the Safe loses with these calls. */
  replaced?: Phrase;
}> {
  const client = await module.getClient();
  let reserved = module.twapReservations.get(client);
  if (!reserved) {
    reserved = new Set();
    module.twapReservations.set(client, reserved);
  }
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
  const calls: TransactionAction[] = [];
  const configured = `${safe.toLowerCase()}:configured`;
  if (!reserved.has(configured)) {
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
    reserved.add(configured);
  }
  // The relayer's allowance is shared by every CoW order of the Safe. As
  // CoW Swap does, one that covers what this run's orders sell is left
  // alone, and a short one is set to exactly that, not raised on top of
  // what was there: a leftover allowance is not kept alive by every order.
  const key = `${safe.toLowerCase()}:allowance:${token.toLowerCase()}`;
  const planned = module.twapAllowances.get(client)?.get(key) ?? {
    allowance,
    needed: 0n,
  };
  const needed = planned.needed + total;
  const covered = planned.allowance >= needed;
  let replaced: Phrase | undefined;
  if (!covered) {
    // USDT-style tokens refuse to change one nonzero allowance to another.
    if (
      planned.allowance > 0n &&
      (await approvalNeedsReset(client, token, COW_VAULT_RELAYER))
    )
      calls.push(approveCall(token, 0n));
    calls.push(approveCall(token, needed));
    // What the chain allowed beyond this run's orders, which may belong to
    // an order of the Safe this script does not know.
    const leftover = planned.allowance - planned.needed;
    if (leftover > 0n) {
      const fmt = await tokenAmountFormatter(module, token);
      const symbol = await tokenLabel(module, token);
      replaced = phrase(
        "$safe allowed CoW's vault relayer $allowed; this TWAP sets that allowance to $needed, so another CoW order of the Safe selling $symbol may no longer fill.",
        { safe, allowed: fmt(allowance), needed: fmt(needed), symbol },
      );
    }
  }
  // Recorded only once the order's actions are returned: an order refused
  // after this (and skipped by a capture) leaves the next one its setup.
  const commit = () => {
    reserved.add(configured);
    const allowances = module.twapAllowances.get(client) ?? new Map();
    module.twapAllowances.set(client, allowances);
    allowances.set(key, {
      allowance: covered ? planned.allowance : needed,
      needed,
    });
  };
  return { calls, commit, replaced };
}

const approveCall = (token: Address, amount: bigint): TransactionAction => ({
  to: token,
  data: encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [COW_VAULT_RELAYER, amount],
  }),
});
