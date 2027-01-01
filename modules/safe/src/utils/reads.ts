import {
  ErrorException,
  ErrorNotFound,
  rethrowUnanswered,
} from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { getAddress, isAddressEqual, parseAbi, sliceHex } from "viem";
import { GUARD_STORAGE_SLOT, SENTINEL } from "../addresses";

export const safeAbi = parseAbi([
  "function approvedHashes(address,bytes32) view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function isOwner(address owner) view returns (bool)",
  "function nonce() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
  "function getStorageAt(uint256 offset, uint256 length) view returns (bytes)",
  "function VERSION() view returns (string)",
]);

export const getOwners = async (
  client: PublicClient,
  safe: Address,
): Promise<Address[]> => {
  try {
    return [
      ...(await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getOwners",
      })),
    ];
  } catch (err) {
    rethrowUnanswered(err);
    throw new ErrorException(`${safe} does not look like a Safe contract`);
  }
};

export const getThreshold = async (
  client: PublicClient,
  safe: Address,
): Promise<bigint> =>
  client.readContract({
    address: safe,
    abi: safeAbi,
    functionName: "getThreshold",
  });

export const getSafeNonce = async (
  client: PublicClient,
  safe: Address,
): Promise<bigint> =>
  client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" });

export const getSafeVersion = async (
  client: PublicClient,
  safe: Address,
): Promise<string> =>
  client.readContract({ address: safe, abi: safeAbi, functionName: "VERSION" });

/** Hash verification assumes the >=1.3.0 EIP-712 domain (chainId +
 *  verifyingContract); older Safes would produce different hashes. */
export const assertSafeVersion = async (
  client: PublicClient,
  safe: Address,
): Promise<string> => {
  let version: string;
  try {
    version = await getSafeVersion(client, safe);
  } catch (err) {
    rethrowUnanswered(err);
    throw new ErrorException(
      `${safe} does not look like a Safe contract (no VERSION())`,
    );
  }
  const [major, minor] = version.split(".").map(Number);
  if (!(major > 1 || (major === 1 && minor >= 3))) {
    throw new ErrorException(
      `Safe ${safe} is version ${version}; only Safe >=1.3.0 is supported (older versions use a chainId-less EIP-712 domain, so the computed hashes would not match)`,
    );
  }
  return version;
};

export const getModules = async (
  client: PublicClient,
  safe: Address,
): Promise<Address[]> => {
  const modules: Address[] = [];
  const seen = new Set<string>();
  let start: Address = SENTINEL;
  for (;;) {
    const [page, next] = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getModulesPaginated",
      args: [start, 100n],
    });
    for (const address of page) {
      const key = address.toLowerCase();
      if (seen.has(key))
        throw new ErrorException(`Safe ${safe} repeated module ${address}`);
      seen.add(key);
      modules.push(address);
    }
    if (next === SENTINEL) break;
    if (!page.length)
      throw new ErrorException(
        `Safe ${safe} returned an empty intermediate module page`,
      );
    // Both versions start *after* the supplied module. In 1.3 next is
    // the first unseen module, in 1.4+ it is the last one on this page.
    start = page[page.length - 1];
  }
  return modules;
};

/** Whether a Safe has at least one module enabled. A Safe that does not
 *  answer is taken to have one: the careful side for whoever asks. */
export const hasModules = async (
  client: PublicClient,
  safe: Address,
): Promise<boolean> => {
  try {
    const [page] = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getModulesPaginated",
      args: [SENTINEL, 1n],
    });
    return page.length > 0;
  } catch {
    return true;
  }
};

/** The address a Safe keeps in one of its storage slots (its guard, its
 *  singleton, its fallback handler). */
export const getSlotAddress = async (
  client: PublicClient,
  safe: Address,
  slot: Hex,
): Promise<Address> => {
  const value = await client.getStorageAt({ address: safe, slot });
  return getAddress(sliceHex(value ?? `0x${"0".repeat(64)}`, 12));
};

export const getGuard = (
  client: PublicClient,
  safe: Address,
  slot: Hex = GUARD_STORAGE_SLOT,
): Promise<Address> => getSlotAddress(client, safe, slot);

/** Predecessor of `entry` in a Safe sentinel linked list (owners or
 *  modules), as required by removeOwner/swapOwner/disableModule. */
export const findListPredecessor = (
  list: Address[],
  entry: Address,
  label: string,
): Address => {
  const index = list.findIndex((item) => isAddressEqual(item, entry));
  if (index === -1) {
    throw new ErrorNotFound(`${label} ${entry} not found on the Safe`);
  }
  return index === 0 ? SENTINEL : list[index - 1];
};
