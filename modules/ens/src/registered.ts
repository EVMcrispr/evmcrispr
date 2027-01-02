import { normalizeEnsName } from "@evmcrispr/sdk";
import {
  type Expression,
  type ExpressionInput,
  eq,
  ne,
  orStop,
  read,
  when,
} from "@evmcrispr/sdk/onchain";
import { labelhash, parseAbi, zeroAddress } from "viem";
import { mainnet } from "viem/chains";
import { ethRegistryMap, requireAddress } from "./addresses";
import { V2_STATUS } from "./ethRegistry";

// The status and the expiry are read as the words they are: checking that they
// fit a smaller type costs a call on-chain, and the registry decides them anyway.
const abi = parseAbi([
  "function getStatus(uint256 anyId) view returns (uint256)",
  "function getSubregistry(string label) view returns (address)",
  "function getOwner(uint256 anyId) view returns (address)",
  "function getExpiry(uint256 anyId) view returns (uint256)",
  "function getResolver(string label) view returns (address)",
]);

const id = (label: string): bigint => BigInt(labelhash(label));

/**
 * What the registry that holds a name says of it: on ENSv2 when its .eth name
 * is registered there, else on ENS v1, which is `v1`. On ENSv2 a .eth name is
 * in the ETHRegistry and a subname in the subregistry of its parent, so a name
 * that migrates before an assertion runs is followed. Only .eth names are on
 * ENSv2.
 */
export function registered(
  name: string,
  what: "getOwner" | "getExpiry" | "getResolver",
  v1: ExpressionInput,
): ExpressionInput {
  const labels = normalizeEnsName(name).split(".");
  if (labels.length < 2 || labels.pop() !== "eth") return v1;
  labels.reverse();

  const isRegistered = (registry: ExpressionInput, label: string): Expression =>
    eq(
      read(registry, abi, "getStatus", [id(label)]),
      BigInt(V2_STATUS.REGISTERED),
    );
  const nameOf = (depth: number): string =>
    `${labels.slice(0, depth).reverse().join(".")}.eth`;

  const ethRegistry = requireAddress(ethRegistryMap, mainnet.id, "ETHRegistry");
  let registry: ExpressionInput = ethRegistry;
  const needed: [Expression, string][] = [];
  for (let depth = 1; depth < labels.length; depth++) {
    const parent = nameOf(depth);
    registry = read(registry, abi, "getSubregistry", [labels[depth - 1]]);
    needed.push(
      [
        ne(registry, zeroAddress),
        `${parent} has no subnames: it is an ENSv2 name without a subregistry`,
      ],
      [
        isRegistered(registry, labels[depth]),
        `${nameOf(depth + 1)} is not registered under the ENSv2 name ${parent}`,
      ],
    );
  }
  const label = labels[labels.length - 1];
  const v2 = needed.reduceRight(
    (value, [holds, message]) => orStop(value, holds, message),
    read(registry, abi, what, [what === "getResolver" ? label : id(label)]),
  );
  return when(isRegistered(ethRegistry, labels[0]), v2, v1);
}
