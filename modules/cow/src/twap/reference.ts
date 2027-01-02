import {
  activeSimMode,
  chainLabel,
  checkLogOrigin,
  ErrorException,
  matchingLogs,
} from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { decodeEventLog, getAddress, isAddressEqual, isHash } from "viem";
import type Cow from "..";
import { programmaticOrder } from "./api";
import { COMPOSABLE_COW, cowAbi, decodeSchedule, orderHash } from "./cow";
import { TWAP_NETWORKS } from "./networks";
import type { ConditionalOrderParams, TwapReference } from "./types";

type Registered = { account: Hex; params: ConditionalOrderParams };

export function parseOrderHash(value: unknown): Hex {
  if (typeof value !== "string" || !isHash(value))
    throw new ErrorException(
      "Invalid TWAP order; pass the order hash bound by cow:twap",
    );
  return value.toLowerCase() as Hex;
}

/** Builds the reference cow:twap would have held, from chain data alone. */
function toReference(
  chainId: number,
  { account, params }: Registered,
): TwapReference {
  decodeSchedule(params);
  return {
    version: 1,
    provider: "CoWSwap",
    chainId,
    owner: getAddress(account),
    params,
    orderHash: orderHash(params),
  };
}

/** Indexer rows are untrusted: each must match a ConditionalOrderCreated
 * event in the receipt of the transaction it names. */
async function indexedRegistrations(
  client: PublicClient,
  chainId: number,
  hash: Hex,
  signal?: AbortSignal,
): Promise<Registered[]> {
  const found: Registered[] = [];
  for (const row of await programmaticOrder(chainId, hash, signal)) {
    signal?.throwIfAborted();
    try {
      const { owner, handler, salt, staticInput, txHash } = row;
      if (
        typeof owner !== "string" ||
        typeof txHash !== "string" ||
        !isHash(txHash)
      )
        continue;
      const params = { handler, salt, staticInput } as ConditionalOrderParams;
      if (orderHash(params) !== hash) continue;
      const receipt = await client.getTransactionReceipt({ hash: txHash });
      if (
        receipt.status !== "success" ||
        receipt.transactionHash?.toLowerCase() !== txHash.toLowerCase()
      )
        continue;
      const created = receipt.logs.some((log) => {
        if (!isAddressEqual(log.address, COMPOSABLE_COW)) return false;
        try {
          checkLogOrigin(receipt, log);
          const event = decodeEventLog({
            abi: cowAbi,
            data: log.data,
            topics: log.topics,
            strict: true,
          });
          return (
            event.eventName === "ConditionalOrderCreated" &&
            isAddressEqual(event.args.owner, owner as Hex) &&
            orderHash(event.args.params) === hash
          );
        } catch {
          return false;
        }
      });
      if (created) found.push({ account: getAddress(owner), params });
    } catch {
      // A malformed or unverifiable row is a miss, not an answer.
    }
  }
  return found;
}

/** Newest blocks first: a just-mined order is usually in the first page. */
async function recentRegistrations(
  client: PublicClient,
  chainId: number,
  hash: Hex,
  owner?: Address,
  signal?: AbortSignal,
): Promise<Registered[]> {
  const registrations = new Map<string, Registered>();
  const head = (await client.getBlock()).number;
  const window = TWAP_NETWORKS[chainId].recentBlocks;
  const floor = head > window ? head - window : 0n;
  let to = head;
  let width = 5000n;
  while (to >= floor) {
    signal?.throwIfAborted();
    const from = to - width + 1n > floor ? to - width + 1n : floor;
    let logs: Awaited<ReturnType<typeof getCreated>>;
    try {
      logs = await getCreated(client, from, to);
    } catch {
      if (width === 1n)
        throw new ErrorException(
          "RPC could not read recent TWAP registrations",
        );
      width = width / 2n || 1n;
      continue;
    }
    // A copy in a newer block must not hide the sender's registration
    // on an older page. Without a sender, two owners already settle it.
    signal?.throwIfAborted();
    for (const { args, removed, blockNumber } of logs) {
      if (
        removed ||
        (blockNumber != null && (blockNumber < from || blockNumber > to)) ||
        orderHash(args.params) !== hash
      )
        continue;
      const registration = { account: args.owner, params: args.params };
      if (owner && isAddressEqual(args.owner, owner)) return [registration];
      registrations.set(args.owner.toLowerCase(), registration);
    }
    if (!owner && registrations.size > 1) break;
    if (from === floor) break;
    to = from - 1n;
  }
  return [...registrations.values()];
}

const getCreated = async (
  client: PublicClient,
  fromBlock: bigint,
  toBlock: bigint,
) =>
  matchingLogs(
    await client.getLogs({
      address: COMPOSABLE_COW,
      event: cowAbi[8],
      fromBlock,
      toBlock,
      strict: true,
    }),
    { address: COMPOSABLE_COW },
  );

/** One registration per order hash; the same params under two accounts
 * would make every later action ambiguous. */
async function single(
  chainId: number,
  hash: Hex,
  found: Registered[],
  owner?: Address,
): Promise<TwapReference | undefined> {
  const refs: TwapReference[] = [];
  let refusal: ErrorException | undefined;
  for (const registered of found) {
    if (refs.some((ref) => isAddressEqual(ref.owner, registered.account)))
      continue;
    try {
      refs.push(toReference(chainId, registered));
    } catch (error) {
      // Registered by an account cow:twap did not create, or with params
      // it would not encode. RPC failures still surface.
      if (!(error instanceof ErrorException)) throw error;
      refusal = error;
    }
  }
  // A verified registration that is not ours is an answer, not a miss.
  if (!refs.length && refusal)
    throw new ErrorException(
      `TWAP order ${hash} exists, but ${refusal.message}; only orders cow:twap created can be managed here`,
    );
  return chooseOwner(hash, refs, owner);
}

function chooseOwner(hash: Hex, refs: TwapReference[], owner?: Address) {
  if (refs.length <= 1) return refs[0];
  const own = owner && refs.find((ref) => isAddressEqual(ref.owner, owner));
  if (!own)
    throw new ErrorException(
      `TWAP order ${hash} is registered by several Safes; run the command from the one that owns it`,
    );
  return own;
}

/**
 * Finds an order by hash: CoW's programmatic-order indexer first, then the
 * most recent blocks for orders it has not indexed yet (or while it is
 * down). Everything used is verified on-chain.
 */
export async function findReference(
  client: PublicClient,
  chainId: number,
  order: unknown,
  {
    external = true,
    owner,
    signal,
  }: {
    external?: boolean;
    signal?: AbortSignal;
    /** Preferred when several Safes registered the same order. */
    owner?: Address;
  } = {},
): Promise<TwapReference> {
  signal?.throwIfAborted();
  const hash = parseOrderHash(order);
  if (!TWAP_NETWORKS[chainId])
    throw new ErrorException(
      `CoWSwap TWAP is not available on ${chainLabel(chainId)}`,
    );
  let indexer = "was skipped";
  if (external) {
    let indexed: Registered[] | undefined;
    try {
      indexed = await indexedRegistrations(client, chainId, hash, signal);
    } catch {
      indexer = "was unavailable";
    }
    signal?.throwIfAborted();
    if (indexed?.length) {
      // The indexer may know an older copy before the sender's registration.
      if (owner && !indexed.some((row) => isAddressEqual(row.account, owner))) {
        try {
          indexed.push(
            ...(await recentRegistrations(
              client,
              chainId,
              hash,
              owner,
              signal,
            )),
          );
        } catch {
          // A node without recent history can still confirm indexed receipts.
          signal?.throwIfAborted();
        }
      }
      const ref = await single(chainId, hash, indexed, owner);
      if (ref) return ref;
    }
    if (indexed) indexer = "does not list it";
  }
  const ref = await single(
    chainId,
    hash,
    await recentRegistrations(client, chainId, hash, owner, signal),
    owner,
  );
  if (ref) return ref;
  throw new ErrorException(
    `TWAP order ${hash} was not found on ${chainLabel(chainId)}: CoW's order indexer ${indexer} and it was not registered in about the last six hours of blocks. An order exists only once its registration transaction is mined.`,
  );
}

/** Orders created earlier in this run resolve before they are mined. */
export async function resolveReference(
  module: Cow,
  order: unknown,
): Promise<TwapReference> {
  const chainId = await module.getChainId();
  const hash = parseOrderHash(order);
  const owner = await module.getSender().catch(() => undefined);
  const cached = module.twapOrders.get(`${chainId}:${hash}`);
  if (cached?.size) return chooseOwner(hash, [...cached.values()], owner);
  return findReference(await module.getClient(), chainId, hash, {
    external: !activeSimMode(module),
    signal: module.context.signal,
    owner,
  });
}

export function rememberReference(module: Cow, ref: TwapReference): void {
  const key = `${ref.chainId}:${ref.orderHash.toLowerCase()}`;
  const orders = module.twapOrders.get(key) ?? new Map<string, TwapReference>();
  orders.set(ref.owner.toLowerCase(), ref);
  module.twapOrders.set(key, orders);
}
