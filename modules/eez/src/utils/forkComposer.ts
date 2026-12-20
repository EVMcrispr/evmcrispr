/**
 * The EEZ composer, inside `sim:fork`: a transaction that calls through an
 * EEZ proxy on a fork is composed the way the chain's composer would, with
 * the far call run on the fork of the other chain (see compose.ts for the
 * entries, and sim's lib/composer.ts for the hook).
 *
 * The forks keep the deployed contracts. The rollup's proof system is the
 * only thing replaced: a proof system of the fork's own, accepting any
 * proof, is registered with the rollup contract.
 *
 * Nested calls (a far call that goes through a proxy in turn) are refused:
 * composing them needs the entries of every hop, worked out together.
 */

import { chainLabel, ErrorException, isChainFailure } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  pad,
  parseAbiParameters,
  toHex,
} from "viem";
import { eezBaseAbi } from "../abis";
import { CROSS_CHAIN_GATES } from "../chains";
import { EEZ_CHAINS } from "../constants";
import {
  ACCEPT_ANY_PROOF,
  type CallResult,
  type CrossChainCall,
  eezL1ComposeAbi,
  eezL2ComposeAbi,
  encodeL1Batch,
  encodeL2Incoming,
  encodeL2Table,
  type L1Entry,
  type L1StaticEntry,
  type L2Entry,
  type L2StaticEntry,
  l1ToL2,
  l2ToL1,
  staticOnL1,
  staticOnL2,
} from "./compose";

// The shapes of sim's hook (modules/sim/src/lib/composer.ts), repeated
// here: the two packages do not depend on each other.
export interface ComposeTx {
  from: Address;
  to?: Address;
  data?: Hex;
  value?: bigint;
  gas?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
}
export interface CallFrame {
  type: string;
  from: Address;
  to?: Address;
  input: Hex;
  output?: Hex;
  value?: Hex;
  error?: string;
  calls?: CallFrame[];
}
export interface ComposeFork {
  chainId: number;
  publicClient: PublicClient;
  rpc(method: string, params: unknown[]): Promise<unknown>;
  send(tx: ComposeTx): Promise<{ status: string; hash: Hex }>;
}
export interface ComposeCtx extends ComposeFork {
  supported: boolean;
  traces: boolean;
  trial(before: ComposeTx[], tx: ComposeTx): Promise<CallFrame>;
  onFork<T>(chainId: number, fn: (fork: ComposeFork) => Promise<T>): Promise<T>;
}

/** The proof system the forks register for the rollup: any proof passes. */
const FORK_PROOF_SYSTEM: Address = "0x00000000000000000000000000000000000E2e01";
/** The account that posts the composed batches on a fork. */
const FORK_COMPOSER: Address = "0x00000000000000000000000000000000000e2E02";
/** Rollup.sol's storage (84a5b52): `threshold` at slot 1,
 *  `verificationKey` (address => bytes32) at slot 2. */
const THRESHOLD_SLOT = pad("0x01");
const VERIFICATION_KEY_SLOT = 2n;
/** Proxy calls composed in one transaction, at most. */
const MAX_CALLS = 8;

/** A proxy call found in a trace. */
interface ProxyCall {
  proxy: Address;
  source: Address;
  data: Hex;
  value: bigint;
  isStatic: boolean;
  /** The protocol had no entry for it: it is still to be composed. */
  unanswered: boolean;
}

/** Whether a call reverted because the protocol had no entry for it. */
const isGate = (revertData: Hex | undefined): boolean =>
  CROSS_CHAIN_GATES.includes((revertData ?? "0x").slice(0, 10).toLowerCase());

const NEEDS_ANVIL =
  "this transaction goes through an EEZ proxy, which only a fork run --using anvil can compose";

/** Whether `address` is a proxy the manager on `client`'s chain created,
 *  and what it stands for. */
async function proxyInfo(
  client: PublicClient,
  manager: Address,
  address: Address,
  cache: Map<string, { target: Address; rollupId: bigint } | null>,
) {
  const key = `${manager}:${address.toLowerCase()}`;
  if (!cache.has(key)) {
    const [exists, target, rollupId] = await client
      .readContract({
        address: manager,
        abi: eezBaseAbi,
        functionName: "authorizedProxies",
        args: [address],
      })
      .catch((err) => {
        // No registry there (a fork from before it was deployed): nothing
        // is a proxy. A node that did not answer has not said so.
        if (isChainFailure(err)) return [false, address, 0n] as const;
        throw new ErrorException(
          `could not tell whether ${address} is an EEZ proxy: ${(err as { shortMessage?: string }).shortMessage ?? (err as Error).message}`,
        );
      });
    cache.set(key, exists ? { target, rollupId } : null);
  }
  return cache.get(key)!;
}

/** The calls into proxies a trace makes, in the order they are made. */
async function proxyCalls(
  frame: CallFrame,
  isProxy: (address: Address) => Promise<boolean>,
  inStatic = false,
  found: ProxyCall[] = [],
): Promise<ProxyCall[]> {
  const isStatic = inStatic || frame.type === "STATICCALL";
  if (frame.to && frame.type !== "DELEGATECALL" && (await isProxy(frame.to))) {
    found.push({
      proxy: frame.to,
      source: frame.from,
      data: frame.input,
      value: BigInt(frame.value ?? "0x0"),
      isStatic,
      unanswered: !!frame.error && isGate(frame.output),
    });
    // What a proxy calls is the protocol's own doing, not the caller's.
    return found;
  }
  for (const call of frame.calls ?? [])
    await proxyCalls(call, isProxy, isStatic, found);
  return found;
}

/** Make the rollup's contract accept the fork's own proof system, alone. */
async function acceptForkProofs(
  l1: ComposeFork,
  registry: Address,
  rollupId: bigint,
): Promise<Hex> {
  const [rollupContract, root] = await l1.publicClient.readContract({
    address: registry,
    abi: eezL1ComposeAbi,
    functionName: "rollups",
    args: [rollupId],
  });
  await l1.rpc("anvil_setCode", [FORK_PROOF_SYSTEM, ACCEPT_ANY_PROOF]);
  const keySlot = keccak256(
    encodeAbiParameters(parseAbiParameters("address, uint256"), [
      FORK_PROOF_SYSTEM,
      VERIFICATION_KEY_SLOT,
    ]),
  );
  await l1.rpc("anvil_setStorageAt", [rollupContract, keySlot, pad("0x01")]);
  await l1.rpc("anvil_setStorageAt", [
    rollupContract,
    THRESHOLD_SLOT,
    pad("0x01"),
  ]);
  return root;
}

/** The code a proxy gets when the registry creates it: read off a trace of
 *  its creation, which leaves nothing behind. */
async function proxyCode(
  fork: ComposeFork,
  registry: Address,
  source: Address,
  sourceRollupId: bigint,
): Promise<Hex | undefined> {
  const trace = (await fork.rpc("debug_traceCall", [
    {
      from: FORK_COMPOSER,
      to: registry,
      data: encodeFunctionData({
        abi: eezBaseAbi,
        functionName: "createCrossChainProxy",
        args: [source, sourceRollupId],
      }),
    },
    "latest",
    { tracer: "callTracer" },
  ])) as CallFrame;
  // The registry may run behind a proxy of its own, one call further in.
  const created = (frame: CallFrame): Hex | undefined =>
    frame.type === "CREATE2"
      ? frame.output
      : frame.calls?.map(created).find((code) => code !== undefined);
  return created(trace);
}

/** What the far side of `call` answers, as the caller's proxy there makes
 *  it. Refuses a far call that goes through a proxy in turn (nested). */
async function farCall(
  fork: ComposeFork,
  registry: Address,
  sourceRollupId: bigint,
  call: CrossChainCall,
): Promise<CallResult> {
  const from = await fork.publicClient.readContract({
    address: registry,
    abi: eezBaseAbi,
    functionName: "computeCrossChainProxyAddress",
    args: [call.source, sourceRollupId],
  });
  const cache = new Map<string, { target: Address; rollupId: bigint } | null>();
  const isProxy = async (address: Address) =>
    (await proxyInfo(fork.publicClient, registry, address, cache)) !== null;
  // The protocol creates the caller's proxy, when it has none, just before
  // the call: the call sees its code.
  const code = (await isProxy(from))
    ? undefined
    : await proxyCode(fork, registry, call.source, sourceRollupId);
  // The proxy pays the value it forwards: give it that for the call.
  const trace = (await fork.rpc("debug_traceCall", [
    {
      from,
      to: call.target,
      data: call.data,
      value: toHex(call.value),
    },
    "latest",
    {
      tracer: "callTracer",
      stateOverrides: {
        [from]: { balance: toHex(call.value), ...(code && { code }) },
      },
    },
  ])) as CallFrame;
  if (
    (await isProxy(call.target)) ||
    (await proxyCalls(trace, isProxy)).length > 0
  )
    throw new ErrorException(
      "this call goes through EEZ proxies on both chains (a nested call), which cannot be composed on a fork",
    );
  return trace.error
    ? { success: false, returnData: trace.output ?? "0x" }
    : { success: true, returnData: trace.output ?? "0x" };
}

export const eezForkComposer = {
  id: "eez",
  explain: (revertData: Hex, chainId: number): string | undefined =>
    EEZ_CHAINS[chainId] && isGate(revertData) ? NEEDS_ANVIL : undefined,
  async compose(
    tx: ComposeTx,
    ctx: ComposeCtx,
  ): Promise<ComposeTx[] | undefined> {
    const near = EEZ_CHAINS[ctx.chainId];
    if (!near) return undefined;
    const far = EEZ_CHAINS[near.peerChainId];
    if (!far) return undefined;
    const cache = new Map<
      string,
      { target: Address; rollupId: bigint } | null
    >();
    const isNearProxy = async (address: Address) =>
      (await proxyInfo(ctx.publicClient, near.registry, address, cache)) !==
      null;

    // Where nothing can be traced, only a call made to a proxy directly can
    // be told apart beforehand; `explain` knows the others by their revert.
    if (!ctx.traces) {
      if (tx.to && (await isNearProxy(tx.to)))
        throw new ErrorException(NEEDS_ANVIL);
      return undefined;
    }
    // A first look, without mining anything: most transactions reach no
    // proxy at all.
    let first: CallFrame;
    try {
      first = (await ctx.rpc("debug_traceCall", [
        {
          from: tx.from,
          ...(tx.to && { to: tx.to }),
          data: tx.data ?? "0x",
          value: toHex(tx.value ?? 0n),
        },
        "latest",
        { tracer: "callTracer" },
      ])) as CallFrame;
    } catch {
      if (tx.to && (await isNearProxy(tx.to)))
        throw new ErrorException(`${NEEDS_ANVIL} (this fork cannot trace it)`);
      return undefined;
    }
    if ((await proxyCalls(first, isNearProxy)).length === 0) return undefined;
    if (!ctx.supported) throw new ErrorException(NEEDS_ANVIL);

    const fromL1 = near.rollupId === 0n;
    const rollupId = fromL1 ? far.rollupId : near.rollupId;
    const l1Registry = fromL1 ? near.registry : far.registry;

    const l1Entries: L1Entry[] = [];
    const l1Static: L1StaticEntry[] = [];
    const l2Entries: L2Entry[] = [];
    const l2Static: L2StaticEntry[] = [];
    let root: Hex | undefined;
    let system: Address | undefined;

    const before = (): ComposeTx[] =>
      fromL1
        ? [
            {
              from: FORK_COMPOSER,
              to: near.registry,
              data: encodeL1Batch(rollupId, FORK_PROOF_SYSTEM, {
                entries: l1Entries,
                staticEntries: l1Static,
              }),
            },
          ]
        : [
            {
              from: system!,
              to: near.registry,
              data: encodeL2Table(l2Entries, l2Static),
            },
          ];

    // The last call composed, by its place among the proxy calls.
    let last = -1;
    for (let composed = 0; ; composed++) {
      const trace = composed === 0 ? first : await ctx.trial(before(), tx);
      const calls = await proxyCalls(trace, isNearProxy);
      // The next one without an entry. Its caller may ignore that it failed,
      // so a transaction that goes through is not yet a composed one.
      let at = calls.findIndex((call, i) => i > last && call.unanswered);
      if (at < 0 && (trace.error || composed === 0) && calls.length > last + 1)
        at = last + 1;
      // Nothing left to compose: the transaction runs, or fails on its own.
      if (at < 0) return composed > 0 ? before() : undefined;
      last = at;
      if (composed === MAX_CALLS)
        throw new ErrorException(
          `a transaction through more than ${MAX_CALLS} EEZ proxies cannot be composed on a fork`,
        );
      const next = calls[at];
      const info = (await proxyInfo(
        ctx.publicClient,
        near.registry,
        next.proxy,
        cache,
      ))!;
      if (info.rollupId !== far.rollupId)
        throw new ErrorException(
          `${next.proxy} stands for a contract on rollup ${info.rollupId}, not on ${chainLabel(near.peerChainId)}: a call to it cannot be composed on a fork`,
        );
      const call: CrossChainCall = {
        isStatic: next.isStatic,
        source: next.source,
        sourceRollupId: near.rollupId,
        target: info.target,
        targetRollupId: info.rollupId,
        value: next.isStatic ? 0n : next.value,
        gas: 0n,
        data: next.data,
      };

      if (fromL1) {
        root ??= await acceptForkProofs(ctx, near.registry, rollupId);
        const result = await ctx.onFork(near.peerChainId, async (fork) => {
          const result = await farCall(fork, far.registry, near.rollupId, call);
          if (!call.isStatic && result.success) {
            const entry = l1ToL2(call, result, root!);
            const system = await fork.publicClient.readContract({
              address: far.registry,
              abi: eezL2ComposeAbi,
              functionName: "SYSTEM_ADDRESS",
            });
            const ran = await fork.send({
              from: system,
              to: far.registry,
              data: encodeL2Incoming(entry.l2),
              value: call.value,
            });
            if (ran.status !== "success")
              throw new ErrorException(
                "the rollup side of a cross-chain call failed on its fork",
              );
          }
          return result;
        });
        if (call.isStatic) l1Static.push(staticOnL1(call, result, root));
        else l1Entries.push(l1ToL2(call, result, root).l1);
      } else {
        system ??= await ctx.publicClient.readContract({
          address: near.registry,
          abi: eezL2ComposeAbi,
          functionName: "SYSTEM_ADDRESS",
        });
        const result = await ctx.onFork(near.peerChainId, async (fork) => {
          root ??= await acceptForkProofs(fork, l1Registry, rollupId);
          const result = await farCall(fork, far.registry, near.rollupId, call);
          if (!call.isStatic) {
            const entry = l2ToL1(call, result, root!);
            const posted = await fork.send({
              from: FORK_COMPOSER,
              to: far.registry,
              data: encodeL1Batch(rollupId, FORK_PROOF_SYSTEM, {
                entries: [entry.l1],
                immediate: 1,
              }),
            });
            if (posted.status !== "success")
              throw new ErrorException(
                "the settling chain's side of a cross-chain call failed on its fork",
              );
          }
          return result;
        });
        if (call.isStatic)
          l2Static.push(staticOnL2(call, result, BigInt(l2Entries.length)));
        else l2Entries.push(l2ToL1(call, result, root!).l2);
      }
    }
  },
};
