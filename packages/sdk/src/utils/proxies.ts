import type { Address, PublicClient } from "viem";
import {
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
} from "viem";

/**
 * Standardized storage slot determined by bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1)
 * and defined on EIP-1967 (https://eips.ethereum.org/EIPS/eip-1967#logic-contract-address)
 */
const EIP1967_STORAGE_SLOT = toHex(
  BigInt(keccak256(toHex("eip1967.proxy.implementation"))) - 1n,
);

const EIP1967_BEACON_STORAGE_SLOT = toHex(
  BigInt(keccak256(toHex("eip1967.proxy.beacon"))) - 1n,
);

const EIP1822_PROXIABLE = keccak256(toHex("PROXIABLE"));

/**
 * Pre-EIP-1967 slot used by OpenZeppelin Upgrades v2 / ZeppelinOS proxies
 * (e.g. Circle's FiatTokenProxy for USDC).  Unlike EIP-1967 this is the raw
 * keccak256 hash without the -1 offset.
 */
const ZEPPELINOS_IMPLEMENTATION_SLOT = keccak256(
  toHex("org.zeppelinos.proxy.implementation"),
);

const EIP1167_PREFIX = "0x363d3d373d3d3d363d73";
const EIP1167_SUFFIX = "5af43d82803e903d91602b57fd5bf3";

const PROXY_ABI = parseAbi([
  "function implementation() public view returns (address)",
  "function childImplementation() external view returns (address)",
  "function masterCopy() external view returns (address)",
]);

const isNonZeroAddress = (addr: Address): boolean => {
  try {
    return !isAddressEqual(addr, zeroAddress);
  } catch {
    return false;
  }
};

/** Only the twelve padding bytes can be discarded. The address itself
 * can start with any number of zero bytes. */
export const addressFromSlot = (
  raw: `0x${string}` | undefined,
): Address | undefined => {
  if (!raw || !/^0x0{24}[0-9a-f]{40}$/i.test(raw)) return undefined;
  const address = `0x${raw.slice(-40)}` as Address;
  return address === zeroAddress ? undefined : address;
};

/**
 * An "implementation address" is only meaningful if it actually has
 * deployed bytecode — a proxy can't `DELEGATECALL` into an EOA or a
 * precompile. Many old contracts (e.g. TheDAO at 0xd98157…) have a
 * fallback that returns `0x01` for any unknown selector, which our
 * `implementation()` / `masterCopy()` probes then decode as the
 * address `0x0000…0001` (the SHA-256 precompile). Filtering out
 * codeless candidates eliminates that whole class of false positives
 * without giving up real proxy detection.
 */
async function isContract(
  address: Address,
  client: PublicClient,
): Promise<boolean> {
  try {
    const code = await client.getCode({ address });
    return !!code && code !== "0x";
  } catch {
    return false;
  }
}

async function resolveBeaconImplementation(
  beaconAddress: Address,
  client: PublicClient,
): Promise<Address | undefined> {
  const results = await client.multicall({
    contracts: [
      {
        address: beaconAddress,
        abi: PROXY_ABI,
        functionName: "implementation",
      },
      {
        address: beaconAddress,
        abi: PROXY_ABI,
        functionName: "childImplementation",
      },
    ],
    allowFailure: true,
  });

  for (const result of results) {
    if (
      result.status === "success" &&
      result.result &&
      isNonZeroAddress(result.result) &&
      (await isContract(result.result, client))
    ) {
      return result.result;
    }
  }

  return undefined;
}

export async function fetchImplementationAddress(
  address: Address,
  client: PublicClient,
  visited = new Set<string>(),
): Promise<Address | undefined> {
  let current = address;
  while (!visited.has(current.toLowerCase())) {
    visited.add(current.toLowerCase());
    const next = await implementationOf(current, client);
    if (!next) return current === address ? undefined : current;
    current = next;
  }
  // A cycle has no final implementation to describe.
  return undefined;
}

async function implementationOf(
  address: Address,
  client: PublicClient,
): Promise<Address | undefined> {
  const [bytecode, eip1967Raw, eip1822Raw, zeosRaw, beaconRaw, fnResults] =
    await Promise.all([
      client.getCode({ address }),
      client.getStorageAt({ address, slot: EIP1967_STORAGE_SLOT }),
      client.getStorageAt({ address, slot: EIP1822_PROXIABLE }),
      client.getStorageAt({ address, slot: ZEPPELINOS_IMPLEMENTATION_SLOT }),
      client.getStorageAt({ address, slot: EIP1967_BEACON_STORAGE_SLOT }),
      client.multicall({
        contracts: [
          { address, abi: PROXY_ABI, functionName: "implementation" },
          { address, abi: PROXY_ABI, functionName: "masterCopy" },
        ],
        allowFailure: true,
      }),
    ]);

  // EIP-1167 minimal proxy (clone) — bytecode pattern
  const code = bytecode?.toLowerCase();
  if (
    code?.startsWith(EIP1167_PREFIX) &&
    code.endsWith(EIP1167_SUFFIX) &&
    code.length === EIP1167_PREFIX.length + 40 + EIP1167_SUFFIX.length
  ) {
    const impl = getAddress(
      `0x${code.slice(EIP1167_PREFIX.length, EIP1167_PREFIX.length + 40)}`,
    );
    return impl === zeroAddress ? undefined : impl;
  }

  // EIP-1967 transparent/UUPS proxy
  const stored =
    addressFromSlot(eip1967Raw) ??
    addressFromSlot(eip1822Raw) ??
    addressFromSlot(zeosRaw);
  if (stored) return stored;

  // Direct implementation() / masterCopy() via multicall3. Old contracts
  // (e.g. TheDAO) have catch-all fallbacks that return non-zero garbage
  // for any unknown selector — we only trust the result when it points
  // at an address that actually has code, since a proxy can't
  // DELEGATECALL into an EOA or a precompile anyway.
  for (const result of fnResults) {
    if (
      result.status === "success" &&
      result.result &&
      isNonZeroAddress(result.result) &&
      (await isContract(result.result, client))
    ) {
      return result.result;
    }
  }

  // EIP-1967 beacon proxy
  const beaconAddr = addressFromSlot(beaconRaw);
  if (beaconAddr) {
    return resolveBeaconImplementation(beaconAddr, client);
  }

  return undefined;
}
