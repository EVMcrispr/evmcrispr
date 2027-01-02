import {
  type Address,
  concat,
  encodeAbiParameters,
  type Hex,
  keccak256,
  type PublicClient,
  pad,
  stringToHex,
} from "viem";

// How Aragon's ACL stores what an account may do: `permissions` is its first
// mapping and `permissionManager` its third.
const EMPTY_PARAMS = keccak256(pad("0x0", { size: 32 }));
const entry = (key: Hex, slot: bigint) =>
  keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }],
      [key, slot],
    ),
  );
const id = (role: string) => keccak256(stringToHex(role));

const store = (client: PublicClient, acl: Address, slot: Hex, value: Hex) =>
  client.request({
    method: "anvil_setStorageAt" as never,
    params: [acl, slot, pad(value, { size: 32 })] as never,
  });

/** Lets `who` perform `role` on `app`. */
export const giveRole = (
  client: PublicClient,
  acl: Address,
  who: Address,
  app: Address,
  role: string,
) =>
  store(
    client,
    acl,
    entry(
      keccak256(concat([stringToHex("PERMISSION"), who, app, id(role)])),
      0n,
    ),
    EMPTY_PARAMS,
  );

/** Makes `who` the one who grants and revokes `role` on `app`. */
export const makeManager = (
  client: PublicClient,
  acl: Address,
  who: Address,
  app: Address,
  role: string,
) =>
  store(
    client,
    acl,
    entry(keccak256(concat([stringToHex("ROLE"), app, id(role)])), 2n),
    who,
  );
