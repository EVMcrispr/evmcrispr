import type { Stage } from "@evmcrispr/sdk";
import { etaFrom, phrase, sighting, wallTime } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { encodeAbiParameters, isAddressEqual, keccak256 } from "viem";
import { accessManagerAbi, defaultAdminRulesAbi } from "./utils";

/** Local replica of AccessManager.hashOperation. */
export const hashOperationLocal = (
  caller: Address,
  target: Address,
  data: Hex,
): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "bytes" }],
      [caller, target, data],
    ),
  );

/** Reads where an operation scheduled on an AccessManager stands: its one
 *  step is the wait. */
export function scheduleReader(
  client: PublicClient,
  manager: Address,
  id: Hex,
): () => Promise<Stage> {
  const operation = sighting();
  return async () => {
    const at = await client.readContract({
      address: manager,
      abi: accessManagerAbi,
      functionName: "getSchedule",
      args: [id],
    });
    if (!at) {
      return operation.gone()
        ? // The manager forgets it in all three cases.
          {
            detail: phrase(
              "No longer scheduled: executed, cancelled or expired",
            ),
            end: "stopped",
          }
        : { over: 0, detail: phrase("Scheduled") };
    }
    operation.seen();
    const until = await wallTime(client, at);
    return until <= Date.now() / 1000
      ? {
          over: 1,
          detail: phrase("Ready. Run `acl:execute-scheduled` next"),
          end: "done",
        }
      : {
          over: 0,
          detail: phrase("Scheduled"),
          eta: etaFrom("Executable", until),
        };
  };
}

/** Reads where the transfer of the default admin role stands: its one step
 *  is the delay. */
export function adminTransferReader(
  client: PublicClient,
  contract: Address,
  newAdmin: Address,
): () => Promise<Stage> {
  const transfer = sighting();
  return async () => {
    const read = { address: contract, abi: defaultAdminRulesAbi } as const;
    const [pending, at] = await client.readContract({
      ...read,
      functionName: "pendingDefaultAdmin",
    });
    if (!at || !isAddressEqual(pending, newAdmin)) {
      const admin = await client.readContract({
        ...read,
        functionName: "defaultAdmin",
      });
      if (isAddressEqual(admin, newAdmin))
        return {
          over: 1,
          detail: phrase("Accepted by the new admin"),
          end: "done",
        };
      return transfer.gone()
        ? {
            detail: phrase("Cancelled on-chain"),
            end: "stopped",
            skipped: true,
          }
        : { over: 0, detail: phrase("Started") };
    }
    transfer.seen();
    const until = await wallTime(client, at);
    return until < Date.now() / 1000
      ? {
          over: 1,
          detail: phrase("The new admin can accept it now"),
          end: "done",
        }
      : {
          over: 0,
          detail: phrase("Started, the new admin accepts it after the delay"),
          eta: etaFrom("Acceptable", until),
        };
  };
}

/** Reads where a change of the delay of admin transfers stands: its one
 *  step is the wait until it applies. */
export function delayChangeReader(
  client: PublicClient,
  contract: Address,
  delay: bigint,
): () => Promise<Stage> {
  const change = sighting();
  return async () => {
    const read = { address: contract, abi: defaultAdminRulesAbi } as const;
    const [pending, at] = await client.readContract({
      ...read,
      functionName: "pendingDefaultAdminDelay",
    });
    if (!at || BigInt(pending) !== delay) {
      const current = await client.readContract({
        ...read,
        functionName: "defaultAdminDelay",
      });
      if (BigInt(current) === delay)
        return {
          over: 1,
          detail: phrase("The new delay applies"),
          end: "done",
        };
      return change.gone()
        ? {
            detail: phrase("Cancelled on-chain"),
            end: "stopped",
            skipped: true,
          }
        : { over: 0, detail: phrase("Scheduled") };
    }
    change.seen();
    return {
      over: 0,
      detail: phrase("Scheduled"),
      eta: etaFrom("Applies", await wallTime(client, at)),
    };
  };
}
