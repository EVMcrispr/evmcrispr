import {
  chainLabel,
  ErrorException,
  isString,
  isTagged,
  Num,
  WRAPPED_NATIVE,
} from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import {
  encodeAbiParameters,
  isAddress,
  keccak256,
  parseAbi,
  parseAbiParameters,
  zeroAddress,
} from "viem";
import type Swaps from "..";
import { chainSources, type Source } from "../sources";
import {
  type Hop,
  type RoutePath,
  type SwapRoute,
  sortedPoolKey,
} from "./search";

/**
 * `--via`: a route given rather than searched. A path is an array of
 * pools, each a record: `[pool:<address>]` for a V2 pair or a V3 pool (or
 * the bare address), `[out:<token> fee:<n> tickSpacing:<n> hooks:<address>]`
 * for a V4 pool (`in:` too when the pool takes the other form of the
 * native currency than the one held). A split route is an array of
 * `[share:<weight> hops:<path>]` records. Every pool is checked on the
 * chain: a V2 or V3 pool must be the one its factory knows, from a factory
 * of one of the chain's sources, and a V4 pool must be initialised.
 */

const poolAbi = parseAbi([
  "function factory() view returns (address)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
]);
const v2FactoryAbi = parseAbi([
  "function getPair(address, address) view returns (address)",
]);
const v3FactoryAbi = parseAbi([
  "function getPool(address, address, uint24) view returns (address)",
]);
const extsloadAbi = parseAbi([
  "function extsload(bytes32 slot) view returns (bytes32)",
]);

/** PoolManager's storage slot of its pools mapping (StateLibrary). */
const POOLS_SLOT = 6n;

type Entries = [string, unknown][];

const isEntries = (v: unknown): v is Entries =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((e) => Array.isArray(e) && e.length === 2 && isString(e[0]));

function record(v: unknown, what: string): Record<string, unknown> {
  if (isString(v)) return { pool: v };
  if (!isEntries(v))
    throw new ErrorException(
      `--via takes pools as records ([pool:<address>] or [out:<token> fee:<n> tickSpacing:<n>]); got ${what}`,
    );
  const fields: Record<string, unknown> = Object.create(null);
  for (const [key, value] of v) {
    if (Object.hasOwn(fields, key))
      throw new ErrorException(`--via: duplicate ${key} in ${what}`);
    fields[key] = value;
  }
  return fields;
}

const number = (v: unknown, name: string): bigint => {
  try {
    const n = Num(v);
    if (n.isInteger()) return n.toBigInt();
  } catch {
    // Invalid text and fractional numbers get the same field-specific error.
  }
  throw new ErrorException(`--via: ${name} must be a whole number`);
};

const address = (v: unknown, name: string): Address => {
  if (isTagged(v) && v.kind === "Address") v = v.value;
  if (typeof v !== "string" || !isAddress(v, { strict: false }))
    throw new ErrorException(`--via: ${name} must be an address`);
  return v as Address;
};

/** The shape of `--via`: paths of pool records, with their shares. */
export function viaPaths(
  via: unknown,
): { share?: bigint; pools: Record<string, unknown>[] }[] {
  if (!Array.isArray(via) || via.length === 0)
    throw new ErrorException("--via takes an array of pools, or of paths");
  const first = isString(via[0]) ? undefined : record(via[0], "it");
  if (first && "hops" in first)
    return via.map((p, i) => {
      const split = record(p, `path ${i + 1}`);
      if (!("hops" in split) || !("share" in split))
        throw new ErrorException(
          "--via: every path of a split route is a record [share:<weight> hops:[...]]",
        );
      const hops = split.hops;
      if (!Array.isArray(hops) || !hops.length)
        throw new ErrorException(`--via: path ${i + 1} has no pools`);
      const share = number(split.share, "share");
      if (share <= 0n)
        throw new ErrorException("--via: each path needs a positive share");
      return {
        share,
        pools: hops.map((h, j) => record(h, `pool ${j + 1}`)),
      };
    });
  return [{ pools: via.map((h, j) => record(h, `pool ${j + 1}`)) }];
}

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

/** The two forms of a currency the pools may hold it in. */
function sameForm(a: Address, b: Address, wrapped: Address | undefined) {
  const norm = (x: Address) =>
    wrapped && x === zeroAddress ? wrapped.toLowerCase() : x.toLowerCase();
  return norm(a) === norm(b);
}

/** A V2 pair or V3 pool, recognised by its factory. */
async function poolHop(
  client: PublicClient,
  chainId: number,
  pool: Address,
  held: Address,
  wrapped: Address | undefined,
): Promise<Hop> {
  const [factory, token0, token1, fee] = await client.multicall({
    allowFailure: true,
    contracts: (["factory", "token0", "token1", "fee"] as const).map(
      (functionName) => ({ address: pool, abi: poolAbi, functionName }),
    ),
  });
  if (
    factory.status !== "success" ||
    token0.status !== "success" ||
    token1.status !== "success"
  )
    throw new ErrorException(
      `--via: ${pool} is not a V2 pair or V3 pool on ${chainLabel(chainId)}`,
    );
  const factoryAddress = factory.result as Address;
  const source = chainSources(chainId).find(
    (s): s is Exclude<Source, { protocol: "v4" }> =>
      s.protocol !== "v4" && same(s.deployment.factory, factoryAddress),
  );
  if (!source)
    throw new ErrorException(
      `--via: pool ${pool} comes from factory ${factoryAddress}, which is no swap source's on ${chainLabel(chainId)}`,
    );
  const [t0, t1] = [token0.result as Address, token1.result as Address];
  const v3 = source.protocol === "v3";
  if (v3 && fee.status !== "success")
    throw new ErrorException(`--via: ${pool} is not a V3 pool`);
  const known = v3
    ? await client.readContract({
        address: source.deployment.factory,
        abi: v3FactoryAbi,
        functionName: "getPool",
        args: [t0, t1, fee.result as number],
      })
    : await client.readContract({
        address: source.deployment.factory,
        abi: v2FactoryAbi,
        functionName: "getPair",
        args: [t0, t1],
      });
  if (!same(known, pool))
    throw new ErrorException(
      `--via: ${source.name}'s factory does not know ${pool}; it is not one of its pools`,
    );
  const tokenIn = sameForm(held, t0, wrapped)
    ? t0
    : sameForm(held, t1, wrapped)
      ? t1
      : undefined;
  if (!tokenIn)
    throw new ErrorException(
      `--via: pool ${pool} does not trade ${held}, the token the path holds there`,
    );
  return {
    protocol: source.protocol,
    source: source.name,
    tokenIn,
    tokenOut: tokenIn === t0 ? t1 : t0,
    fee: v3 ? (fee.result as number) : 3000,
    tickSpacing: 0,
  };
}

/** The id of a V4 pool, as the PoolManager keys it. */
function poolId(key: ReturnType<typeof sortedPoolKey>): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters("address, address, uint24, int24, address"),
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  );
}

async function v4Hop(
  client: PublicClient,
  chainId: number,
  pool: Record<string, unknown>,
  held: Address,
  wrapped: Address | undefined,
): Promise<Hop> {
  const source = chainSources(chainId).find((s) => s.protocol === "v4");
  if (source?.protocol !== "v4")
    throw new ErrorException(
      `--via: there are no V4 pools on ${chainLabel(chainId)}`,
    );
  const tokenIn = pool.in === undefined ? held : address(pool.in, "in");
  if (!sameForm(tokenIn, held, wrapped))
    throw new ErrorException(
      `--via: a V4 pool takes ${tokenIn} where the path holds ${held}`,
    );
  const tokenOut = address(pool.out, "out");
  const fee = Number(number(pool.fee, "fee"));
  const tickSpacing = Number(number(pool.tickSpacing, "tickSpacing"));
  const hooks =
    pool.hooks === undefined ? zeroAddress : address(pool.hooks, "hooks");
  if (fee < 0 || fee >= 2 ** 24)
    throw new ErrorException("--via: fee must fit uint24");
  if (tickSpacing <= 0 || tickSpacing >= 2 ** 15)
    throw new ErrorException(
      "--via: tickSpacing must fit int16 and be positive",
    );
  const key = sortedPoolKey(tokenIn, tokenOut, fee, tickSpacing, hooks);
  const slot = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, uint256"), [
      poolId(key),
      POOLS_SLOT,
    ]),
  );
  const slot0 = await client.readContract({
    address: source.deployment.poolManager,
    abi: extsloadAbi,
    functionName: "extsload",
    args: [slot],
  });
  // sqrtPriceX96 is the low 160 bits of slot0; zero until initialised.
  if ((BigInt(slot0) & ((1n << 160n) - 1n)) === 0n)
    throw new ErrorException(
      `--via: there is no V4 pool ${tokenIn}/${tokenOut} with fee ${fee}, tick spacing ${tickSpacing} and hooks ${hooks}`,
    );
  return {
    protocol: "v4",
    source: source.name,
    tokenIn,
    tokenOut,
    fee,
    tickSpacing,
    ...(hooks !== zeroAddress ? { hooks } : {}),
  };
}

/** `--via` as a checked route from `tokenIn` to `tokenOut`. */
export async function resolveVia(
  module: Swaps,
  chainId: number,
  tokenIn: Address,
  tokenOut: Address,
  via: unknown,
): Promise<SwapRoute> {
  const client = (await module.getClient()) as PublicClient;
  const wrapped = WRAPPED_NATIVE[chainId];
  const paths: RoutePath[] = [];
  for (const [i, { share, pools }] of viaPaths(via).entries()) {
    const hops: Hop[] = [];
    let held = tokenIn;
    for (const pool of pools) {
      const hop =
        pool.pool !== undefined
          ? await poolHop(
              client,
              chainId,
              address(pool.pool, "pool"),
              held,
              wrapped,
            )
          : await v4Hop(client, chainId, pool, held, wrapped);
      hops.push(hop);
      held = hop.tokenOut;
    }
    if (!sameForm(held, tokenOut, wrapped))
      throw new ErrorException(
        `--via: ${paths.length > 0 || share !== undefined ? `path ${i + 1}` : "the path"} ends in ${held}, not in the token bought`,
      );
    paths.push({ hops, ...(share !== undefined ? { share } : {}) });
  }
  return { paths };
}
