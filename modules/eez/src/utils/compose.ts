/**
 * The EEZ protocol's entries, built the way the composer builds them, for a
 * fork that has no composer (`sim:fork`). They follow the deployed core,
 * eez-core-protocol 84a5b52 (`src/interfaces/IEEZ.sol`,
 * `src/interfaces/IEEZL2.sol`, `src/base/EEZBase.sol`).
 *
 * On a fork nothing proves them: the rollup's proof system is replaced by
 * code that accepts any proof (`stubProofSystem`), and its state root never
 * moves.
 */

import type { Address, Hex } from "viem";
import {
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  keccak256,
  parseAbi,
  parseAbiParameters,
  zeroHash,
} from "viem";

/** One cross-chain call, as the protocol hashes it. */
export interface CrossChainCall {
  isStatic: boolean;
  /** The caller, on its own chain. */
  source: Address;
  sourceRollupId: bigint;
  /** The contract called, on the other chain. */
  target: Address;
  targetRollupId: bigint;
  value: bigint;
  /** Gas committed into the call's identity: 0 on ChiadoX. */
  gas: bigint;
  data: Hex;
}

/** What the far call did. */
export interface CallResult {
  success: boolean;
  returnData: Hex;
}

/** `computeCrossChainCallHash`: `keccak256(abi.encode(...))` of the call. */
export function callHash(c: CrossChainCall): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "bool, address, uint64, address, uint64, uint256, uint64, bytes",
      ),
      [
        c.isStatic,
        c.source,
        c.sourceRollupId,
        c.target,
        c.targetRollupId,
        c.value,
        c.gas,
        c.data,
      ],
    ),
  );
}

// Rolling-hash tags (EEZBase.sol:40-45).
const CALL_BEGIN = 1;
const CALL_END = 2;

/** L1's entry seed: the rollups' starting roots, then the entry's identity
 *  (`EEZBase._rollingHashEntryBegin`). */
function l1Seed(
  updates: readonly { rollupId: bigint; currentRoot: Hex }[],
  proxyEntryHash: Hex,
): Hex {
  let roots: Hex = zeroHash;
  for (const u of updates)
    roots = keccak256(
      encodePacked(
        ["bytes32", "uint64", "bytes32"],
        [roots, u.rollupId, u.currentRoot],
      ),
    );
  return keccak256(
    encodePacked(["bytes32", "bytes32"], [roots, proxyEntryHash]),
  );
}

/** L2's entry seed (`EEZL2._seedRollingHash`). */
function l2Seed(proxyEntryHash: Hex): Hex {
  return keccak256(
    encodePacked(["bytes32", "bytes32"], [zeroHash, proxyEntryHash]),
  );
}

/** A call that ran, folded into a rolling hash (CALL_BEGIN, CALL_END). The
 *  call's identity is hashed with gas 0 (`ZERO_CALL_GAS`). */
function foldCall(hash: Hex, call: CrossChainCall, result: CallResult): Hex {
  const begun = keccak256(
    encodePacked(
      ["bytes32", "uint8", "bytes32"],
      [hash, CALL_BEGIN, callHash({ ...call, gas: 0n })],
    ),
  );
  return keccak256(
    encodePacked(
      ["bytes32", "uint8", "bool", "bytes"],
      [begun, CALL_END, result.success, result.returnData],
    ),
  );
}

const STRUCTS = [
  "struct RollupIdWithProofSystems { uint64 rollupId; uint64[] proofSystemIndexes; }",
  "struct ExpectedRootPerRollup { uint64 rollupId; bytes32 root; }",
  "struct RollupUpdate { uint64 rollupId; int192 etherDelta; bytes32 currentRoot; bytes32 newRoot; }",
  "struct L2ToL1Call { uint16 revertNextNCalls; bool isStatic; uint64 gas; address sourceAddress; uint64 sourceRollupId; address targetAddress; uint256 value; bytes data; }",
  "struct ExpectedL1ToL2Call { bytes32 expectedL1toL2Hash; L2ToL1Call[] l2ToL1Calls; bytes32 revertedOrStaticRollingHash; bool success; bytes returnData; }",
  "struct ExecutionEntry { RollupUpdate[] rollupUpdates; bytes32 proxyEntryHash; L2ToL1Call[] l2ToL1Calls; ExpectedL1ToL2Call[] expectedL1ToL2Calls; bytes32 rollingHash; uint64 destinationRollupId; bool success; bytes returnData; }",
  "struct StaticExecutionEntry { ExpectedRootPerRollup[] expectedRoots; bytes32 proxyEntryHash; L2ToL1Call[] l2ToL1Calls; bytes32 rollingHash; uint64 destinationRollupId; bool success; bytes returnData; }",
  "struct ProofSystemBatchPerVerificationEntries { ExpectedRootPerRollup[] expectedRootPerRollup; ExecutionEntry[] entries; StaticExecutionEntry[] staticEntries; uint256 immediateEntryCount; uint256 immediateStaticEntryCount; address[] proofSystems; RollupIdWithProofSystems[] rollupIdsWithProofSystems; uint256[] blobIndices; bytes callData; bytes[] proofs; uint64 blockNumber; bool bindMsgSenderInPublicInput; }",
] as const;

/** The L1 registry's composition surface (EEZ.sol at 84a5b52). */
export const eezL1ComposeAbi = parseAbi([
  ...STRUCTS,
  "function postAndVerifyBatch(ProofSystemBatchPerVerificationEntries batch)",
  "function rollups(uint64 rollupId) view returns (address rollupContract, bytes32 root, uint256 etherBalance)",
]);

const L2_STRUCTS = [
  "struct CrossChainCall { uint16 revertNextNCalls; bool isStatic; uint64 gas; address sourceAddress; uint64 sourceRollupId; address targetAddress; uint256 value; bytes data; }",
  "struct ExpectedOutgoingCrossChainCall { bytes32 expectedOutgoingHash; CrossChainCall[] incomingCalls; bytes32 revertedOrStaticRollingHash; bool success; bytes returnData; }",
  "struct ExecutionEntry { bytes32 proxyEntryHash; CrossChainCall[] incomingCalls; ExpectedOutgoingCrossChainCall[] expectedOutgoingCalls; bytes32 rollingHash; bool success; bytes returnData; }",
  "struct StaticExecutionEntryL2 { uint256 expectedEntryIndex; bytes32 proxyEntryHash; CrossChainCall[] incomingCalls; bytes32 rollingHash; bool success; bytes returnData; }",
] as const;

/** The L2 manager's composition surface (EEZL2.sol at 84a5b52). */
export const eezL2ComposeAbi = parseAbi([
  ...L2_STRUCTS,
  "function loadExecutionTable(ExecutionEntry[] entries, StaticExecutionEntryL2[] staticEntries) payable",
  "function executeIncomingCrossChainCall(ExecutionEntry[] entries, StaticExecutionEntryL2[] staticEntries) payable returns (bytes)",
  "function SYSTEM_ADDRESS() view returns (address)",
  "function ROLLUP_ID() view returns (uint64)",
  "function entryIndex() view returns (uint256)",
]);

/** Code that returns true to any call: the proof system on a fork. */
export const ACCEPT_ANY_PROOF: Hex = "0x600160005260206000f3";

/** An entry of the L1 registry (`ExecutionEntry` in IEEZ.sol). */
export interface L1Entry {
  rollupUpdates: {
    rollupId: bigint;
    etherDelta: bigint;
    currentRoot: Hex;
    newRoot: Hex;
  }[];
  proxyEntryHash: Hex;
  l2ToL1Calls: ReturnType<typeof asCall>[];
  expectedL1ToL2Calls: [];
  rollingHash: Hex;
  destinationRollupId: bigint;
  success: boolean;
  returnData: Hex;
}

/** A static entry of the L1 registry (`StaticExecutionEntry`). */
export interface L1StaticEntry {
  expectedRoots: { rollupId: bigint; root: Hex }[];
  proxyEntryHash: Hex;
  l2ToL1Calls: [];
  rollingHash: Hex;
  destinationRollupId: bigint;
  success: boolean;
  returnData: Hex;
}

/** An entry of the L2 manager (`ExecutionEntry` in IEEZL2.sol). */
export interface L2Entry {
  proxyEntryHash: Hex;
  incomingCalls: ReturnType<typeof asCall>[];
  expectedOutgoingCalls: [];
  rollingHash: Hex;
  success: boolean;
  returnData: Hex;
}

/** A static entry of the L2 manager (`StaticExecutionEntryL2`). */
export interface L2StaticEntry {
  expectedEntryIndex: bigint;
  proxyEntryHash: Hex;
  incomingCalls: [];
  rollingHash: Hex;
  success: boolean;
  returnData: Hex;
}

/** A call as both sides' structs carry it (`L2ToL1Call`, `CrossChainCall`). */
function asCall(c: CrossChainCall) {
  return {
    revertNextNCalls: 0,
    isStatic: c.isStatic,
    gas: c.gas,
    sourceAddress: c.source,
    sourceRollupId: c.sourceRollupId,
    targetAddress: c.target,
    value: c.value,
    data: c.data,
  };
}

/** The rollup's one state update in an entry: the root does not move on a
 *  fork, and `etherDelta` is the ether that enters the rollup. */
function update(rollupId: bigint, etherDelta: bigint, root: Hex) {
  return [{ rollupId, etherDelta, currentRoot: root, newRoot: root }];
}

/**
 * A Chiado transaction calling the Chiado proxy of a rollup contract.
 * `l1` goes into the batch posted in that transaction's block; `l2` is run
 * on the rollup by its system address (`encodeL2Incoming`), with
 * `call.value` attached.
 */
export function l1ToL2(
  call: CrossChainCall,
  result: CallResult,
  root: Hex,
): { l1: L1Entry; l2: L2Entry } {
  const peh = callHash(call);
  const rollupUpdates = update(call.targetRollupId, call.value, root);
  return {
    l1: {
      rollupUpdates,
      proxyEntryHash: peh,
      l2ToL1Calls: [],
      expectedL1ToL2Calls: [],
      rollingHash: l1Seed(rollupUpdates, peh),
      destinationRollupId: call.targetRollupId,
      success: result.success,
      returnData: result.returnData,
    },
    l2: {
      proxyEntryHash: peh,
      incomingCalls: [asCall(call)],
      expectedOutgoingCalls: [],
      rollingHash: foldCall(l2Seed(peh), call, result),
      success: result.success,
      returnData: result.returnData,
    },
  };
}

/**
 * A rollup transaction calling the rollup proxy of a Chiado contract.
 * `l1` is the rollup's transaction entry, run at once by the batch that
 * carries it (`immediate`); `l2` goes into the table loaded in the rollup
 * transaction's block. The ether leaves the rollup with the call.
 */
export function l2ToL1(
  call: CrossChainCall,
  result: CallResult,
  root: Hex,
): { l1: L1Entry; l2: L2Entry } {
  const peh = callHash(call);
  // The ether leaves the rollup only when the call goes through: the
  // registry counts a failed call's value as never sent.
  const rollupUpdates = update(
    call.sourceRollupId,
    result.success ? -call.value : 0n,
    root,
  );
  return {
    l1: {
      rollupUpdates,
      proxyEntryHash: zeroHash,
      l2ToL1Calls: [asCall(call)],
      expectedL1ToL2Calls: [],
      rollingHash: foldCall(l1Seed(rollupUpdates, zeroHash), call, result),
      destinationRollupId: call.sourceRollupId,
      // A rollup transaction entry always succeeds and returns nothing
      // (`L2TxEntryNotCanonical`): the call's own outcome is in its hash.
      success: true,
      returnData: "0x",
    },
    l2: {
      proxyEntryHash: peh,
      incomingCalls: [],
      expectedOutgoingCalls: [],
      rollingHash: l2Seed(peh),
      success: result.success,
      returnData: result.returnData,
    },
  };
}

/** A Chiado contract reading a rollup contract through its Chiado proxy. */
export function staticOnL1(
  call: CrossChainCall,
  result: CallResult,
  root: Hex,
): L1StaticEntry {
  return {
    expectedRoots: [{ rollupId: call.targetRollupId, root }],
    proxyEntryHash: callHash(call),
    l2ToL1Calls: [],
    rollingHash: zeroHash,
    destinationRollupId: call.targetRollupId,
    success: result.success,
    returnData: result.returnData,
  };
}

/** A rollup contract reading a Chiado contract through its rollup proxy,
 *  after `entryIndex` of the table's entries were consumed. */
export function staticOnL2(
  call: CrossChainCall,
  result: CallResult,
  entryIndex: bigint,
): L2StaticEntry {
  return {
    expectedEntryIndex: entryIndex,
    proxyEntryHash: callHash(call),
    incomingCalls: [],
    rollingHash: zeroHash,
    success: result.success,
    returnData: result.returnData,
  };
}

/** `postAndVerifyBatch` calldata: the entries of one rollup, checked by
 *  `proofSystem` alone. The first `immediate` entries run in the batch's
 *  own transaction; the rest wait for a call in the same block. Every batch
 *  replaces the one before it in the same block, so a block has one. */
export function encodeL1Batch(
  rollupId: bigint,
  proofSystem: Address,
  parts: {
    entries?: readonly L1Entry[];
    staticEntries?: readonly L1StaticEntry[];
    immediate?: number;
  },
): Hex {
  return encodeFunctionData({
    abi: eezL1ComposeAbi,
    functionName: "postAndVerifyBatch",
    args: [
      {
        expectedRootPerRollup: [],
        entries: (parts.entries ?? []) as any,
        staticEntries: (parts.staticEntries ?? []) as any,
        immediateEntryCount: BigInt(parts.immediate ?? 0),
        immediateStaticEntryCount: 0n,
        proofSystems: [proofSystem],
        rollupIdsWithProofSystems: [{ rollupId, proofSystemIndexes: [0n] }],
        blobIndices: [],
        callData: "0x",
        proofs: ["0x"],
        blockNumber: 0n,
        bindMsgSenderInPublicInput: false,
      },
    ],
  });
}

/** `loadExecutionTable` calldata, sent by the rollup's system address. */
export function encodeL2Table(
  entries: readonly L2Entry[],
  staticEntries: readonly L2StaticEntry[],
): Hex {
  return encodeFunctionData({
    abi: eezL2ComposeAbi,
    functionName: "loadExecutionTable",
    args: [entries as any, staticEntries as any],
  });
}

/** `executeIncomingCrossChainCall` calldata, sent by the rollup's system
 *  address with the call's value: runs one incoming call on the rollup. */
export function encodeL2Incoming(entry: L2Entry): Hex {
  return encodeFunctionData({
    abi: eezL2ComposeAbi,
    functionName: "executeIncomingCrossChainCall",
    args: [[entry] as any, []],
  });
}
