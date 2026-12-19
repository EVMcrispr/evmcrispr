import type { Stage } from "@evmcrispr/sdk";
import { wallTime, words } from "@evmcrispr/sdk";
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

/** How many readings may miss what was just sent. */
const UNSEEN = 3;

/** Reads where an operation scheduled on an AccessManager stands: its one
 *  step is the wait. */
export function scheduleReader(
  client: PublicClient,
  manager: Address,
  id: Hex,
): () => Promise<Stage> {
  let unseen = 0;
  let seen = false;
  return async () => {
    const at = await client.readContract({
      address: manager,
      abi: accessManagerAbi,
      functionName: "getSchedule",
      args: [id],
    });
    if (!at) {
      unseen += 1;
      return seen || unseen >= UNSEEN
        ? // The manager forgets it in all three cases.
          {
            detail: words`No longer scheduled: executed, cancelled or expired`,
            end: "stopped",
          }
        : { over: 0, detail: words`Scheduled` };
    }
    seen = true;
    const until = await wallTime(client, at);
    return until <= Date.now() / 1000
      ? {
          over: 1,
          detail: words`Ready. Run \`acl:execute-scheduled\` next`,
          end: "done",
        }
      : {
          over: 0,
          detail: words`Scheduled`,
          eta: {
            label: "Executable in",
            due: "Executable now",
            dated: "Executable from",
            until,
          },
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
  let unseen = 0;
  let seen = false;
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
          detail: words`Accepted by the new admin`,
          end: "done",
        };
      unseen += 1;
      return seen || unseen >= UNSEEN
        ? { detail: words`Cancelled on-chain`, end: "stopped", skipped: true }
        : { over: 0, detail: words`Started` };
    }
    seen = true;
    const until = await wallTime(client, at);
    return until < Date.now() / 1000
      ? { over: 1, detail: words`The new admin can accept it now`, end: "done" }
      : {
          over: 0,
          detail: words`Started, the new admin accepts it after the delay`,
          eta: {
            label: "Acceptable in",
            due: "Acceptable now",
            dated: "Acceptable from",
            until,
          },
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
  let unseen = 0;
  let seen = false;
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
        return { over: 1, detail: words`The new delay applies`, end: "done" };
      unseen += 1;
      return seen || unseen >= UNSEEN
        ? { detail: words`Cancelled on-chain`, end: "stopped", skipped: true }
        : { over: 0, detail: words`Scheduled` };
    }
    seen = true;
    return {
      over: 0,
      detail: words`Scheduled`,
      eta: {
        label: "Applies in",
        due: "Applies now",
        dated: "Applies from",
        until: await wallTime(client, at),
      },
    };
  };
}
