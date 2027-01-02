/**
 * Group member-set reconstruction from Semaphore events.
 *
 * The contract stores only the LeanIMT nodes, so the ordered leaf array is
 * replayed from MemberAdded / MembersAdded / MemberUpdated / MemberRemoved
 * logs (removal sets the leaf to 0 and keeps the tree size — zk-kit
 * InternalLeanIMT._remove delegates to _update(oldLeaf, 0, siblings)).
 * After every replay the reconstructed lean root is asserted against the
 * on-chain root, so a reconstruction bug can never produce unprovable or
 * wrong-tree proofs silently.
 *
 * Scans are chunked (public RPCs cap wide ranges) and cached incrementally
 * per (chain, group) on the module instance for the session.
 */

import { type Hash2, leanRoot } from "@evmcrispr/module-circom";
import {
  ErrorException,
  type EventLog,
  fetchEventLogs,
  type Module,
  phrase,
  type Report,
} from "@evmcrispr/sdk";
import type { AbiEvent } from "viem";
import type Semaphore from "..";
import {
  MEMBER_ADDED,
  MEMBER_REMOVED,
  MEMBER_UPDATED,
  MEMBERS_ADDED,
  readSemaphore,
  requireSemaphore,
} from "./semaphore";

const MEMBER_EVENTS: AbiEvent[] = [
  MEMBER_ADDED,
  MEMBERS_ADDED,
  MEMBER_UPDATED,
  MEMBER_REMOVED,
];

async function getMemberLogs(
  module: Module,
  groupId: bigint,
  fromBlock: bigint,
  toBlock: bigint,
  report?: Report,
): Promise<EventLog[]> {
  const { address } = await requireSemaphore(module);
  const client = await module.getClient();
  return fetchEventLogs(client, {
    address,
    events: MEMBER_EVENTS,
    args: { groupId },
    fromBlock,
    toBlock,
    onProgress: (done, total) =>
      report?.busy(
        phrase("Scanning blocks for the members of group $group", {
          group: groupId,
        }),
        {
          done,
          total,
        },
      ),
  });
}

function replay(members: bigint[], logs: EventLog[]): void {
  for (const log of logs) {
    const args = log.args;
    switch (log.eventName) {
      case "MemberAdded":
        members[Number(args.index)] = args.identityCommitment as bigint;
        break;
      case "MembersAdded": {
        const start = Number(args.startIndex);
        (args.identityCommitments as bigint[]).forEach((commitment, i) => {
          members[start + i] = commitment;
        });
        break;
      }
      case "MemberUpdated":
        members[Number(args.index)] = args.newIdentityCommitment as bigint;
        break;
      case "MemberRemoved":
        members[Number(args.index)] = 0n;
        break;
    }
  }
}

/**
 * The ordered member (leaf) array of a group, replayed from events and
 * root-checked against the contract. Removed members appear as 0.
 */
export async function getGroupMembers(
  module: Semaphore,
  groupId: bigint,
  h: Hash2,
  report?: Report,
): Promise<bigint[]> {
  const { chainId, deployBlock } = await requireSemaphore(module);
  const client = await module.getClient();
  // cacheTime 0: viem caches block numbers for seconds, which under a
  // simulation (blocks mined per action) would hide just-added members.
  const latest = await client.getBlockNumber({ cacheTime: 0 });
  const key = `${chainId}:${groupId}`;
  const cached = module.getMemberCache(key);
  const members = cached ? [...cached.members] : [];
  const fromBlock = cached ? cached.lastBlock + 1n : deployBlock;
  if (fromBlock <= latest) {
    replay(
      members,
      await getMemberLogs(module, groupId, fromBlock, latest, report),
    );
  }
  const onchainRoot = await readSemaphore(module, "getMerkleTreeRoot", [
    groupId,
  ]);
  const replayedRoot = members.length ? leanRoot(members, h) : 0n;
  if (replayedRoot !== onchainRoot) {
    throw new ErrorException(
      `semaphore: reconstructed member set of group ${groupId} does not match the on-chain root (got ${replayedRoot}, expected ${onchainRoot}) — the RPC may have missed events; retry or lower $semaphore:deployBlock`,
    );
  }
  module.setMemberCache(key, { members: [...members], lastBlock: latest });
  return members;
}
