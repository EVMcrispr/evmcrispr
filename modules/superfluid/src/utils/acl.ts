import type { Action, Module } from "@evmcrispr/sdk";
import { described, ErrorException, encodeAction, Num } from "@evmcrispr/sdk";

import {
  getSmartCompileContext,
  increasedAllowance,
  isRuntimeValue,
  type Live,
  type SmartAmount,
  smartOperation,
  smartRead,
  smartReadOutput,
  smartValueAs,
} from "@evmcrispr/sdk/onchain";
import type { Abi, Address } from "viem";
import { cfaForwarderAbi } from "../abis";
import { cfaForwarder } from "../addresses";
import { INT96_MAX } from "./rate";

// Flow operator permission bitmask (Superfluid Definitions.sol).
export const PERM_CREATE = 1;
export const PERM_UPDATE = 2;
export const PERM_DELETE = 4;
export const PERM_FULL = 7;

export function parsePermissions(value: string | undefined): number {
  if (value === undefined || value === "full") return PERM_FULL;
  let mask = 0;
  for (const part of value.split(",")) {
    switch (part.trim()) {
      case "create":
        mask |= PERM_CREATE;
        break;
      case "update":
        mask |= PERM_UPDATE;
        break;
      case "delete":
        mask |= PERM_DELETE;
        break;
      default:
        throw new ErrorException(
          `unknown permission "${part.trim()}" — use full or a comma-separated set of create,update,delete`,
        );
    }
  }
  return mask;
}

export async function getOperatorPermissions(
  module: Module,
  token: Address,
  owner: Address,
  operator: Address,
): Promise<{ permissions: number; flowrateAllowance: bigint }> {
  const client = await module.getClient();
  const chainId = await module.getChainId();
  const [permissions, flowrateAllowance] = (await client.readContract({
    address: cfaForwarder(chainId),
    abi: cfaForwarderAbi as Abi,
    functionName: "getFlowOperatorPermissions",
    args: [token, owner, operator],
  })) as [number, bigint];
  return { permissions, flowrateAllowance };
}

const PERMISSIONS =
  "getFlowOperatorPermissions(address,address,address) returns (uint8,int96)";

/** The rate `operator` may still open streams with: in a smart batch, what
 *  it is when the batch runs. */
export async function operatorRate(
  module: Module,
  token: Address,
  owner: Address,
  operator: Address | Live,
): Promise<SmartAmount> {
  if (!isRuntimeValue(operator) && !getSmartCompileContext(module))
    return (await getOperatorPermissions(module, token, owner, operator))
      .flowrateAllowance;
  return smartReadOutput(
    module,
    cfaForwarder(await module.getChainId()),
    PERMISSIONS,
    [token, owner, operator],
    1,
  );
}

/**
 * Actions needed so `operator` can manage `owner`'s flows of `token`: one
 * updateFlowOperatorPermissions that merges the missing `permissions` into
 * those there are. The rate it may open streams with is an allowance like an
 * ERC-20's: `rateAllowance` is added to what is left of it
 * (`increasedAllowance`), or replaces it with "exact". Nothing when that changes
 * nothing.
 */
export async function buildOperatorGrantActions(
  module: Module,
  token: Address,
  owner: Address,
  operator: Address,
  permissions: number,
  rateAllowance: SmartAmount,
  mode: "increase" | "exact" = "increase",
): Promise<Action[]> {
  const chainId = await module.getChainId();
  const ctx = getSmartCompileContext(module);
  if (ctx) {
    const args = [token, owner, operator];
    const existingPermissions = smartReadOutput(
      module,
      cfaForwarder(chainId),
      PERMISSIONS,
      args,
      0,
    );
    const existingRate = smartReadOutput(
      module,
      cfaForwarder(chainId),
      PERMISSIONS,
      args,
      1,
    );
    // Preserve existing grants; add only the required finite rate budget.
    // Convert a nonnegative signed int96 through the normal ABI bounds guard.
    const currentRate = smartRead(
      module,
      ctx.operators,
      "max(int256,int256) returns (int256)",
      [existingRate, 0n],
      { type: "int256" },
    );
    const unsigned = {
      ...currentRate,
      abiType: { type: "uint256" },
    };
    const required =
      typeof rateAllowance === "bigint"
        ? rateAllowance
        : smartValueAs(module, { type: "uint256" }, rateAllowance);
    const wanted =
      mode === "exact"
        ? required
        : await increasedAllowance(module, unsigned, required, INT96_MAX);
    return [
      encodeAction(
        cfaForwarder(chainId),
        "updateFlowOperatorPermissions(address,address,uint8,int96)",
        [
          token,
          operator,
          smartOperation(
            module,
            "bitOr",
            existingPermissions,
            BigInt(permissions),
          ),
          wanted,
        ],
      ),
    ];
  }
  if (typeof rateAllowance !== "bigint")
    throw new ErrorException("runtime grant requires a smart batch");
  const current = await getOperatorPermissions(module, token, owner, operator);

  const mergedPermissions = current.permissions | permissions;
  const mergedAllowance = (
    mode === "exact"
      ? rateAllowance
      : await increasedAllowance(
          module,
          current.flowrateAllowance,
          rateAllowance,
          INT96_MAX,
        )
  ) as bigint;
  if (
    mergedPermissions === current.permissions &&
    mergedAllowance === current.flowrateAllowance
  )
    return [];

  return [
    described(
      encodeAction(
        cfaForwarder(chainId),
        "updateFlowOperatorPermissions(address,address,uint8,int96)",
        [
          token,
          operator,
          Num.fromBigInt(BigInt(mergedPermissions)),
          Num.fromBigInt(mergedAllowance),
        ],
      ),
      "let the scheduler manage the stream",
      { noun: "permission", leaves: "The permission stays" },
    ),
  ];
}
