import type {
  Action,
  BlockExpressionNode,
  Module,
  NodesInterpreters,
} from "@evmcrispr/sdk";
import {
  asCalls,
  collectBlock,
  ErrorException,
  Num,
  rethrowUnanswered,
} from "@evmcrispr/sdk";

import type { Address, Hex, PublicClient } from "viem";
import { encodeAbiParameters, keccak256, parseAbi, toHex } from "viem";

export const governorAbi = parseAbi([
  "function state(uint256 proposalId) view returns (uint8)",
  "function getProposalId(address[] targets, uint256[] values, bytes[] calldatas, bytes32 descriptionHash) view returns (uint256)",
  "function hashProposal(address[] targets, uint256[] values, bytes[] calldatas, bytes32 descriptionHash) view returns (uint256)",
  "function timelock() view returns (address)",
  "function proposalSnapshot(uint256 proposalId) view returns (uint256)",
  "function proposalDeadline(uint256 proposalId) view returns (uint256)",
  "function proposalEta(uint256 proposalId) view returns (uint256)",
  "function proposalVotes(uint256 proposalId) view returns (uint256 againstVotes, uint256 forVotes, uint256 abstainVotes)",
  "function quorum(uint256 timepoint) view returns (uint256)",
  "function token() view returns (address)",
  "function clock() view returns (uint48)",
  "function CLOCK_MODE() view returns (string)",
  "function COUNTING_MODE() view returns (string)",
]);

/** The account a governor's proposals execute from: its timelock when it
 *  has one (GovernorTimelockControl), else the governor itself. */
export async function governorExecutor(
  module: Module,
  governor: Address,
): Promise<Address> {
  const client = await module.getClient();
  try {
    return await client.readContract({
      address: governor,
      abi: governorAbi,
      functionName: "timelock",
    });
  } catch (err) {
    rethrowUnanswered(err);
    return governor;
  }
}

export const timelockAbi = parseAbi([
  "function getTimestamp(bytes32 id) view returns (uint256)",
  "function getMinDelay() view returns (uint256)",
  "function isOperationPending(bytes32 id) view returns (bool)",
  "function isOperationReady(bytes32 id) view returns (bool)",
  "function isOperationDone(bytes32 id) view returns (bool)",
]);

/** Integer bigint from a Num or numeric string. */
export function toBigIntValue(value: unknown): bigint {
  const num = value instanceof Num ? value : Num(String(value));
  if (!num.isInteger()) {
    throw new ErrorException(`expected an integer, got ${value}`);
  }
  return num.toBigInt();
}

/** keccak256 hash of a proposal description, as used by queue/execute/cancel. */
export function hashDescription(description: string): Hex {
  return keccak256(toHex(description));
}

/**
 * Local replica of Governor.hashProposal: the default proposal id is
 * uint256(keccak256(abi.encode(targets, values, calldatas, descriptionHash))).
 */
export function hashProposalLocal(
  targets: Address[],
  values: bigint[],
  calldatas: Hex[],
  descriptionHash: Hex,
): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [
          { type: "address[]" },
          { type: "uint256[]" },
          { type: "bytes[]" },
          { type: "bytes32" },
        ],
        [targets, values, calldatas, descriptionHash],
      ),
    ),
  );
}

/**
 * Local replica of TimelockController.hashOperationBatch:
 * keccak256(abi.encode(targets, values, payloads, predecessor, salt)).
 */
export function hashOperationBatchLocal(
  targets: Address[],
  values: bigint[],
  payloads: Hex[],
  predecessor: Hex,
  salt: Hex,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address[]" },
        { type: "uint256[]" },
        { type: "bytes[]" },
        { type: "bytes32" },
        { type: "bytes32" },
      ],
      [targets, values, payloads, predecessor, salt],
    ),
  );
}

/** "a call", "3 calls". */
export const callCount = (calls: unknown[]): string =>
  calls.length === 1 ? "a call" : `${calls.length} calls`;

export interface BlockActions {
  /** The actions themselves, for a command that does not make them yet
   *  (`Task.carry`). */
  inner: Action[];
  targets: Address[];
  values: Num[];
  calldatas: Hex[];
  totalValue: bigint;
}

/**
 * Run a block of commands into the (targets, values, calldatas) arrays a
 * Governor proposal is made of. `sender` is who its calls are made from.
 */
export async function collectBlockActions(
  commandName: string,
  block: BlockExpressionNode,
  interpreters: NodesInterpreters,
  { module, sender }: { module: Module; sender: Address },
): Promise<BlockActions> {
  const name = `governor:${commandName}`;
  const inner = await collectBlock(module, block, interpreters, {
    name,
    sender,
  });
  if (inner.length === 0)
    throw new ErrorException(`${name} block must contain at least one action`);

  const calls = asCalls(inner, name);
  return {
    inner,
    targets: calls.map((call) => call.to),
    values: calls.map((call) => Num.fromBigInt(call.value)),
    calldatas: calls.map((call) => call.data),
    totalValue: calls.reduce((sum, call) => sum + call.value, 0n),
  };
}

/**
 * Resolve the proposal id the way the governor would: getProposalId (v5.3+)
 * covers sequential-id governors, hashProposal covers older ones, and the
 * local hash replica covers governors that expose neither.
 */
export async function resolveProposalId(
  client: PublicClient,
  governor: Address,
  targets: Address[],
  values: bigint[],
  calldatas: Hex[],
  descriptionHash: Hex,
): Promise<bigint> {
  for (const functionName of ["getProposalId", "hashProposal"] as const) {
    try {
      return await client.readContract({
        address: governor,
        abi: governorAbi,
        functionName,
        args: [targets, values, calldatas, descriptionHash],
      });
    } catch (err) {
      rethrowUnanswered(err);
      // fall through to the next resolution strategy
    }
  }
  return hashProposalLocal(targets, values, calldatas, descriptionHash);
}
