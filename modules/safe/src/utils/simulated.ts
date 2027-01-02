import type { NodesInterpreters } from "@evmcrispr/sdk";
import { ErrorException, registerRelayHandler } from "@evmcrispr/sdk";
import type { Address } from "viem";
import {
  encodeAbiParameters,
  type Hex,
  isAddressEqual,
  keccak256,
  numberToHex,
} from "viem";
import type Safe from "..";
import { safeAbi } from "./reads";
import { EXECUTION_FAILURE, EXECUTION_SUCCESS, executionEvent } from "./safeTx";
import { type SafeSignable, signableHashes } from "./signables";
import type { ServiceDelegate } from "./txService";

/**
 * The Safe Transaction Service of a simulation.
 *
 * Inside `sim:fork` nothing is posted to the real service and no wallet
 * signs. What `safe:propose` would have queued is kept here instead, in the
 * run's off-chain overlay, which the fork clears when it ends; the service
 * reads look here first, so `safe:confirm` and `safe:execute <hash>` find
 * it. A confirmation cannot be a signature (the fork impersonates accounts,
 * it holds no keys), so it is written as the on-chain approval the Safe
 * counts the same way: `approvedHashes[owner][hash]`, straight into the
 * Safe's storage, with no transaction.
 */
interface SimulatedItem {
  signable: SafeSignable;
  executed: boolean;
}

const QUEUE_KEY = "safe:service";

const queueOf = (module: Safe): Map<string, SimulatedItem> | undefined =>
  module.offchain.get<Map<string, SimulatedItem>>(QUEUE_KEY);

const itemHash = (signable: SafeSignable) =>
  signableHashes(signable).finalHash.toLowerCase();

/** Queue `signable` on the simulated service, as its proposal would. */
export function recordSimulated(module: Safe, signable: SafeSignable): void {
  const queue = module.offchain.update<Map<string, SimulatedItem>>(
    QUEUE_KEY,
    (prev) => prev ?? new Map(),
  );
  const hash = itemHash(signable);
  if (!queue.has(hash)) queue.set(hash, { signable, executed: false });
  if (signable.kind !== "transaction") return;
  // Building an execution can itself be part of a proposal. Only the
  // emitting Safe's event consumes the queued item, even inside a batch.
  registerRelayHandler(module, {
    id: "safe:service",
    sourceEvents: () => [
      { topic: EXECUTION_SUCCESS },
      { topic: EXECUTION_FAILURE },
    ],
    async parse(log, { srcChainId }) {
      const event = executionEvent(log);
      const item = event && queue.get(event.hash);
      if (
        item?.signable.kind === "transaction" &&
        item.signable.chainId === srcChainId &&
        isAddressEqual(item.signable.safe, log.address)
      )
        item.executed = true;
      // The service only observes the execution. No delivery is needed.
      return null;
    },
    async buildDelivery() {
      return [];
    },
  });
}

/** The item with `hash` queued on the simulated service, if any. */
export const simulatedItem = (
  module: Safe,
  chainId: number,
  hash: string,
): SimulatedItem | undefined => {
  const item = queueOf(module)?.get(hash.toLowerCase());
  return item?.signable.chainId === chainId ? item : undefined;
};

export type SimulatedTransaction = SimulatedItem & {
  signable: Extract<SafeSignable, { kind: "transaction" }>;
};

/** The transactions queued on the simulated service, of `safe` when one is
 *  given. */
export const simulatedTransactions = (
  module: Safe,
  chainId: number,
  safe?: Address,
): SimulatedTransaction[] =>
  [...(queueOf(module)?.values() ?? [])].filter(
    (item): item is SimulatedTransaction =>
      item.signable.kind === "transaction" &&
      item.signable.chainId === chainId &&
      (!safe || isAddressEqual(item.signable.safe, safe)),
  );

const DELEGATES_KEY = "safe:service:delegates";

/** What the simulation did to the service's delegates of one chain:
 *  the ones it added, and the ones (its own or the real service's) it
 *  removed. */
interface SimulatedDelegates {
  added: ServiceDelegate[];
  removed: Set<string>;
}

export const delegationKey = (
  d: Pick<ServiceDelegate, "safe" | "delegate" | "delegator">,
) => `${d.safe ?? ""}:${d.delegate}:${d.delegator}`.toLowerCase();

const delegatesOf = (module: Safe, chainId: number) =>
  module.offchain
    .update<Map<number, SimulatedDelegates>>(
      DELEGATES_KEY,
      (prev) => prev ?? new Map(),
    )
    .get(chainId);

const delegatesToWrite = (module: Safe, chainId: number) => {
  const chains = module.offchain.update<Map<number, SimulatedDelegates>>(
    DELEGATES_KEY,
    (prev) => prev ?? new Map(),
  );
  let state = chains.get(chainId);
  if (!state) {
    state = { added: [], removed: new Set() };
    chains.set(chainId, state);
  }
  return state;
};

/** Add `delegation` on the simulated service. */
export function addSimulatedDelegate(
  module: Safe,
  chainId: number,
  delegation: ServiceDelegate,
): void {
  const state = delegatesToWrite(module, chainId);
  const key = delegationKey(delegation);
  state.removed.delete(key);
  state.added = [
    ...state.added.filter((d) => delegationKey(d) !== key),
    delegation,
  ];
}

/** Remove `delegation` on the simulated service, whoever listed it. */
export function removeSimulatedDelegate(
  module: Safe,
  chainId: number,
  delegation: Pick<ServiceDelegate, "safe" | "delegate" | "delegator">,
): void {
  const state = delegatesToWrite(module, chainId);
  const key = delegationKey(delegation);
  state.added = state.added.filter((d) => delegationKey(d) !== key);
  state.removed.add(key);
}

/** The delegates the real service lists, as the simulation left them:
 *  without the ones it removed, with the ones it added that match `query`.
 *  A service that cannot be asked is only an error when the simulation
 *  touched no delegate. */
export async function withSimulatedDelegates(
  module: Safe,
  chainId: number,
  real: () => Promise<ServiceDelegate[]>,
): Promise<ServiceDelegate[]> {
  const state = delegatesOf(module, chainId);
  if (!state) return real();
  const listed = await real().catch(() => []);
  module.context?.signal?.throwIfAborted();
  const added = new Set(state.added.map(delegationKey));
  return [
    ...listed.filter((d) => {
      const key = delegationKey(d);
      return !state.removed.has(key) && !added.has(key);
    }),
    ...state.added,
  ];
}

/** `approvedHashes` is the ninth storage variable of every Safe from v1.0.0
 *  on: mapping(address owner => mapping(bytes32 hash => uint256)). */
const APPROVED_HASHES_SLOT = 8n;

const approvalSlot = (owner: Address, hash: Hex): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }],
      [
        hash,
        keccak256(
          encodeAbiParameters(
            [{ type: "address" }, { type: "uint256" }],
            [owner, APPROVED_HASHES_SLOT],
          ),
        ),
      ],
    ),
  );

/**
 * Record `owner`'s confirmation of `signable` in a simulation: its on-chain
 * approval, written into the Safe's storage on the fork and read back
 * through the Safe before anything relies on it.
 */
export async function confirmInSimulation(
  module: Safe,
  interpreters: NodesInterpreters,
  signable: SafeSignable,
  owner: Address,
  commandName: string,
): Promise<void> {
  if (!interpreters.actionCallback)
    throw new ErrorException(
      `${commandName} needs a fork to simulate a confirmation on: run it inside sim:fork`,
    );
  const hash = signableHashes(signable).finalHash;
  await interpreters.actionCallback({
    type: "rpc",
    method: "sim_setStorageAt",
    params: [
      signable.safe,
      approvalSlot(owner, hash),
      numberToHex(1n, { size: 32 }),
    ],
  });
  const client = await module.getClient();
  const approved = await client.readContract({
    address: signable.safe,
    abi: safeAbi,
    functionName: "approvedHashes",
    args: [owner, hash],
  });
  if (approved === 0n)
    throw new ErrorException(
      `${commandName} could not record the simulated confirmation: Safe ${signable.safe} does not keep its approved hashes where a Safe does`,
    );
}
