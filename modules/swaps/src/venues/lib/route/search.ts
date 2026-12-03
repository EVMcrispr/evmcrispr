import { chainLabel, ErrorNotFound, tokenLabel } from "@evmcrispr/sdk";
import type { Address, PublicClient } from "viem";
import { parseAbi, zeroAddress } from "viem";
import type Swaps from "../../..";
import type {
  V2Deployment,
  V3Deployment,
  V4Deployment,
} from "../../../addresses";
import {
  BASE_TOKENS,
  V3_FEE_TIERS,
  V4_FEE_TIERS,
  WRAPPED_NATIVE,
} from "../../../addresses";

/**
 * Route search across Uniswap's pools, after the way the Uniswap app's
 * router picks a route, without splitting an order: every path from the
 * input to the output through the chain's common tokens (up to three
 * hops), each hop on the pool that gives the most among the V2 pair, the
 * V3 fee tiers and the hookless V4 pools, and the paths ranked by what
 * they deliver once their gas is paid. Every quote is read from the chain
 * (batched through Multicall3), so a fork is searched like a live chain.
 */

export type Protocol = "v2" | "v3" | "v4";

/** One pool of a route. Tokens are the pool's own currencies: a V2 or V3
 *  pool trades the wrapped native token, a V4 pool may trade either the
 *  native currency (zero address) or the wrapped token. */
export interface Hop {
  protocol: Protocol;
  tokenIn: Address;
  tokenOut: Address;
  /** V3/V4 fee tier; 3000 for a V2 pair. */
  fee: number;
  /** V4 tick spacing; 0 for V2/V3. */
  tickSpacing: number;
}

export interface FoundRoute {
  hops: Hop[];
  amountIn: bigint;
  amountOut: bigint;
  /** Estimated gas of the swaps themselves, without the router's overhead. */
  gas: bigint;
}

export interface RouteSources {
  v2?: V2Deployment;
  v3?: V3Deployment;
  v4?: V4Deployment;
}

export interface SearchRequest {
  chainId: number;
  tokenIn: Address;
  tokenOut: Address;
  amount: bigint;
  kind: "exactIn" | "exactOut";
}

export interface SearchOptions {
  /** Hops a path may have (the app's router allows three). */
  maxHops?: number;
  /** Whether consecutive hops may trade the native currency in different
   *  forms (ETH into a pool that takes WETH), which only the Universal
   *  Router's wrap and unwrap commands bridge. */
  mixForms?: boolean;
  /** The routes kept along each path: "mixed" takes each hop's best pool
   *  of any version, a version takes that version's pools only. Ranking
   *  after gas then weighs a mixed route against the single-version ones
   *  it beats before gas. */
  modes?: Mode[];
}

export type Mode = "mixed" | Protocol;

/** A leg's best pool, overall and per version. */
interface LegChoice {
  best: Leg | null;
  byProtocol: Partial<Record<Protocol, Leg>>;
}

const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

// A swap without a price limit runs until it fills or the pool's price
// reaches one of these bounds, having run out of liquidity.
const MIN_SQRT_RATIO = 4295128739n;
const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;

/** Gas a V2 hop takes, which no quoter estimates. */
const V2_HOP_GAS = 80_000n;

const v2Abi = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function getAmountsIn(uint256 amountOut, address[] path) view returns (uint256[] amounts)",
]);

// QuoterV2 and V4Quoter functions are state-mutating-but-revert by design;
// declaring them `view` lets eth_call drive them.
const v3QuoterAbi = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) view returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) view returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const v4QuoterAbi = parseAbi([
  "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }",
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) view returns (uint256 amountOut, uint256 gasEstimate)",
  "function quoteExactOutputSingle(QuoteExactSingleParams params) view returns (uint256 amountIn, uint256 gasEstimate)",
]);

const MAX_UINT128 = (1n << 128n) - 1n;

/** The node a token is in the search: the native currency and its wrapped
 *  token are one node. */
const NATIVE = "native";
type Node = Address | typeof NATIVE;

/** A pool to quote for one leg, and how to read its answer. */
interface Candidate {
  hop: Hop;
  call: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  };
  read: (result: unknown) => { amount: bigint; gas: bigint } | null;
}

/** The best pool found for one leg. */
interface Leg {
  hop: Hop;
  /** The other side of the leg: output for exact input, input for exact
   *  output. */
  amount: bigint;
  gas: bigint;
}

export function sortedPoolKey(
  a: Address,
  b: Address,
  fee: number,
  tickSpacing: number,
) {
  const [currency0, currency1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  return { currency0, currency1, fee, tickSpacing, hooks: zeroAddress };
}

function v2Candidates(
  sources: RouteSources,
  a: Address,
  b: Address,
  amount: bigint,
  kind: SearchRequest["kind"],
): Candidate[] {
  if (!sources.v2) return [];
  return [
    {
      hop: {
        protocol: "v2",
        tokenIn: a,
        tokenOut: b,
        fee: 3000,
        tickSpacing: 0,
      },
      call: {
        address: sources.v2.router,
        abi: v2Abi,
        functionName: kind === "exactIn" ? "getAmountsOut" : "getAmountsIn",
        args: [amount, [a, b]],
      },
      read: (result) => {
        const amounts = result as bigint[];
        const value = kind === "exactIn" ? amounts[1] : amounts[0];
        return value > 0n ? { amount: value, gas: V2_HOP_GAS } : null;
      },
    },
  ];
}

function v3Candidates(
  sources: RouteSources,
  a: Address,
  b: Address,
  amount: bigint,
  kind: SearchRequest["kind"],
): Candidate[] {
  if (!sources.v3) return [];
  const quoter = sources.v3.quoter;
  return V3_FEE_TIERS.map((fee) => ({
    hop: { protocol: "v3", tokenIn: a, tokenOut: b, fee, tickSpacing: 0 },
    call: {
      address: quoter,
      abi: v3QuoterAbi,
      functionName:
        kind === "exactIn" ? "quoteExactInputSingle" : "quoteExactOutputSingle",
      args: [
        kind === "exactIn"
          ? {
              tokenIn: a,
              tokenOut: b,
              amountIn: amount,
              fee,
              sqrtPriceLimitX96: 0n,
            }
          : { tokenIn: a, tokenOut: b, amount, fee, sqrtPriceLimitX96: 0n },
      ],
    },
    read: (result) => {
      const [value, sqrtPriceX96After, , gas] = result as [
        bigint,
        bigint,
        number,
        bigint,
      ];
      // A pool whose price ran to a bound could not take the whole amount:
      // its quote is what part of it would fetch.
      if (
        sqrtPriceX96After <= MIN_SQRT_RATIO + 1n ||
        sqrtPriceX96After >= MAX_SQRT_RATIO - 1n
      )
        return null;
      return value > 0n ? { amount: value, gas } : null;
    },
  }));
}

function v4Candidates(
  sources: RouteSources,
  a: Address,
  b: Address,
  amount: bigint,
  kind: SearchRequest["kind"],
): Candidate[] {
  if (!sources.v4 || a === b || amount > MAX_UINT128) return [];
  const quoter = sources.v4.quoter;
  return V4_FEE_TIERS.map(([fee, tickSpacing]) => {
    const poolKey = sortedPoolKey(a, b, fee, tickSpacing);
    const zeroForOne = poolKey.currency0.toLowerCase() === a.toLowerCase();
    return {
      hop: { protocol: "v4", tokenIn: a, tokenOut: b, fee, tickSpacing },
      call: {
        address: quoter,
        abi: v4QuoterAbi,
        functionName:
          kind === "exactIn"
            ? "quoteExactInputSingle"
            : "quoteExactOutputSingle",
        args: [{ poolKey, zeroForOne, exactAmount: amount, hookData: "0x" }],
      },
      read: (result) => {
        const [value, gas] = result as [bigint, bigint];
        return value > 0n ? { amount: value, gas } : null;
      },
    } satisfies Candidate;
  });
}

/** Quotes per Multicall3 batch to begin with. */
const BATCH = 16;

type CallResult =
  | { status: "success"; result: unknown }
  | { status: "failure" };

/**
 * Read a round of quotes through Multicall3, one batch after another (a
 * simulation's fork answers one eth_call at a time on shared state). A
 * batch can fail as a whole, where a node caps an eth_call's gas or a fork
 * caps how often it replays a call to fetch the state it reads; viem then
 * reports one error for every call of the batch. Such a batch is read again
 * in halves, so that a pool's own failure stays its own.
 */
async function multicall(
  client: PublicClient,
  calls: Candidate["call"][],
): Promise<CallResult[]> {
  const out: CallResult[] = [];
  for (let i = 0; i < calls.length; i += BATCH)
    out.push(...(await batch(client, calls.slice(i, i + BATCH))));
  return out;
}

async function batch(
  client: PublicClient,
  calls: Candidate["call"][],
): Promise<CallResult[]> {
  const results = (await client.multicall({
    contracts: calls as any,
    allowFailure: true,
    multicallAddress: MULTICALL3,
    // One batch, one eth_call.
    batchSize: 0,
  })) as (CallResult & { error?: unknown })[];
  const shared =
    results[0]?.status === "failure" ? results[0].error : undefined;
  const wholeFailed =
    calls.length > 1 &&
    shared !== undefined &&
    results.every((r) => r.status === "failure" && r.error === shared);
  if (!wholeFailed) return results;
  const half = Math.ceil(calls.length / 2);
  return [
    ...(await batch(client, calls.slice(0, half))),
    ...(await batch(client, calls.slice(half))),
  ];
}

/**
 * A V4 quote does not say whether the pool took the whole amount: the
 * opposite quote checks it. An exact-input quote whose output costs
 * noticeably less than the input ran the pool dry, as does an exact-output
 * quote whose input does not buy the output back.
 */
async function v4Filled(
  client: PublicClient,
  legs: { leg: Leg; asked: bigint }[],
  sources: RouteSources,
  kind: SearchRequest["kind"],
): Promise<boolean[]> {
  const opposite = kind === "exactIn" ? "exactOut" : "exactIn";
  const checks = legs.map(({ leg }) =>
    v4Candidates(
      sources,
      leg.hop.tokenIn,
      leg.hop.tokenOut,
      leg.amount,
      opposite,
    ).find((c) => c.hop.fee === leg.hop.fee),
  );
  const results = await multicall(
    client,
    checks.filter((c): c is Candidate => !!c).map((c) => c.call),
  );
  let i = 0;
  return checks.map((check, j) => {
    if (!check) return false;
    const r = results[i++];
    if (r.status !== "success") return false;
    const read = check.read(r.result);
    if (!read) return false;
    const { asked } = legs[j];
    // Exact input: what buys the output back must be (nearly) the input.
    // Exact output: what the input buys must reach the output.
    return kind === "exactIn"
      ? read.amount * 10_000n >= asked * 9_990n
      : read.amount * 10_000n >= asked * 9_990n;
  });
}

/** The forms a node takes in a pool of one protocol. */
function forms(
  node: Node,
  protocol: Protocol,
  wrapped: Address | undefined,
  endpoint: Address | undefined,
  mixForms: boolean,
): Address[] {
  if (node !== NATIVE) return [node];
  if (protocol !== "v4") return wrapped ? [wrapped] : [];
  // A V4 endpoint keeps the form the swap names; inside a route, a native
  // node is the native currency unless forms may mix.
  if (endpoint !== undefined) return [endpoint];
  return mixForms && wrapped ? [zeroAddress, wrapped] : [zeroAddress];
}

/**
 * Quote one round of legs: every leg the paths need at this depth, each
 * against every pool that could serve it, keeping the best pool per leg.
 */
async function quoteLegs(
  client: PublicClient,
  sources: RouteSources,
  wrapped: Address | undefined,
  legs: {
    from: Node;
    to: Node;
    amount: bigint;
    fromEndpoint?: Address;
    toEndpoint?: Address;
  }[],
  kind: SearchRequest["kind"],
  mixForms: boolean,
): Promise<LegChoice[]> {
  const perLeg = legs.map(({ from, to, amount, fromEndpoint, toEndpoint }) => {
    const candidates: Candidate[] = [];
    for (const protocol of ["v2", "v3", "v4"] as const) {
      for (const a of forms(from, protocol, wrapped, fromEndpoint, mixForms))
        for (const b of forms(to, protocol, wrapped, toEndpoint, mixForms)) {
          if (a.toLowerCase() === b.toLowerCase()) continue;
          const make =
            protocol === "v2"
              ? v2Candidates
              : protocol === "v3"
                ? v3Candidates
                : v4Candidates;
          candidates.push(...make(sources, a, b, amount, kind));
        }
    }
    return candidates;
  });
  const results = await multicall(
    client,
    perLeg.flat().map((c) => c.call),
  );

  let i = 0;
  const answered = perLeg.map((candidates, j) => {
    const found: Leg[] = [];
    for (const candidate of candidates) {
      const r = results[i++];
      if (r.status !== "success") continue;
      const read = candidate.read(r.result);
      if (read)
        found.push({ hop: candidate.hop, amount: read.amount, gas: read.gas });
    }
    return { found, asked: legs[j].amount };
  });

  // Check the V4 answers before trusting them.
  const v4 = answered.flatMap(({ found, asked }) =>
    found.filter((l) => l.hop.protocol === "v4").map((leg) => ({ leg, asked })),
  );
  const filled = await v4Filled(client, v4, sources, kind);
  const dry = new Set(v4.filter((_, k) => !filled[k]).map(({ leg }) => leg));

  const better = (leg: Leg, than: Leg | null | undefined) =>
    !than ||
    (kind === "exactIn" ? leg.amount > than.amount : leg.amount < than.amount);
  return answered.map(({ found }) => {
    const choice: LegChoice = { best: null, byProtocol: {} };
    for (const leg of found) {
      if (dry.has(leg)) continue;
      if (better(leg, choice.best)) choice.best = leg;
      if (better(leg, choice.byProtocol[leg.hop.protocol]))
        choice.byProtocol[leg.hop.protocol] = leg;
    }
    return choice;
  });
}

const nodeOf = (token: Address, wrapped: Address | undefined): Node =>
  token === zeroAddress ||
  (wrapped !== undefined && token.toLowerCase() === wrapped.toLowerCase())
    ? NATIVE
    : token;

/** Paths of nodes from the input to the output through the common tokens. */
function nodePaths(start: Node, end: Node, bases: Node[], maxHops: number) {
  const middle = bases.filter(
    (b, i) => b !== start && b !== end && bases.indexOf(b) === i,
  );
  const paths: Node[][] = [[start, end]];
  if (maxHops >= 2) for (const b of middle) paths.push([start, b, end]);
  if (maxHops >= 3)
    for (const b1 of middle)
      for (const b2 of middle) if (b1 !== b2) paths.push([start, b1, b2, end]);
  return paths;
}

/**
 * Every path the search finds a pool for at each hop, quoted for the
 * request: exact input hop by hop from the input, exact output hop by hop
 * back from the output.
 */
export async function searchRoutes(
  module: Swaps,
  sources: RouteSources,
  req: SearchRequest,
  { maxHops = 3, mixForms = false, modes = ["mixed"] }: SearchOptions = {},
): Promise<FoundRoute[]> {
  const client = (await module.getClient()) as PublicClient;
  const wrapped = WRAPPED_NATIVE[req.chainId];
  const start = nodeOf(req.tokenIn, wrapped);
  const end = nodeOf(req.tokenOut, wrapped);
  if (start === end) return [];
  const bases = (BASE_TOKENS[req.chainId] ?? (wrapped ? [wrapped] : [])).map(
    (t) => nodeOf(t, wrapped),
  );
  const exactIn = req.kind === "exactIn";

  // Walk each path from the side whose amount is known.
  const paths = nodePaths(start, end, bases, maxHops).map((p) =>
    exactIn ? p : [...p].reverse(),
  );
  const known = exactIn ? req.tokenIn : req.tokenOut;
  const other = exactIn ? req.tokenOut : req.tokenIn;

  interface Walk {
    path: Node[];
    mode: Mode;
    legs: Leg[];
    amount: bigint;
  }
  let partials: Walk[] = paths.flatMap((path) =>
    modes.map((mode) => ({ path, mode, legs: [], amount: req.amount })),
  );
  const done: Walk[] = [];

  for (let depth = 0; partials.length; depth++) {
    const asks = new Map<string, number>();
    const legs: Parameters<typeof quoteLegs>[3] = [];
    const askOf = partials.map((p) => {
      const from = p.path[depth];
      const to = p.path[depth + 1];
      // A leg runs from the side already quoted, in trading order.
      const [tokenFrom, tokenTo] = exactIn ? [from, to] : [to, from];
      const fromEndpoint =
        exactIn && depth === 0
          ? known
          : !exactIn && depth === p.path.length - 2
            ? other
            : undefined;
      const toEndpoint =
        exactIn && depth === p.path.length - 2
          ? other
          : !exactIn && depth === 0
            ? known
            : undefined;
      const key = `${tokenFrom}>${tokenTo}:${p.amount}:${fromEndpoint}:${toEndpoint}`;
      let index = asks.get(key);
      if (index === undefined) {
        index = legs.length;
        asks.set(key, index);
        legs.push({
          from: tokenFrom,
          to: tokenTo,
          amount: p.amount,
          fromEndpoint,
          toEndpoint,
        });
      }
      return index;
    });
    const quoted = await quoteLegs(
      client,
      sources,
      wrapped,
      legs,
      req.kind,
      mixForms,
    );

    const next: Walk[] = [];
    partials.forEach((p, k) => {
      const choice = quoted[askOf[k]];
      const leg = p.mode === "mixed" ? choice.best : choice.byProtocol[p.mode];
      if (!leg) return;
      const extended = {
        path: p.path,
        mode: p.mode,
        legs: [...p.legs, leg],
        amount: leg.amount,
      };
      if (depth + 2 === p.path.length) done.push(extended);
      else next.push(extended);
    });
    partials = next;
  }

  // A mixed walk that took one version's pools all along is that version's
  // walk again.
  const seen = new Set<string>();
  const unique = done.filter(({ legs }) => {
    const id = legs
      .map(
        (l) =>
          `${l.hop.protocol}:${l.hop.tokenIn}:${l.hop.tokenOut}:${l.hop.fee}`,
      )
      .join("|");
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return unique.map(({ legs, amount }) => {
    const ordered = exactIn ? legs : [...legs].reverse();
    return {
      hops: ordered.map((l) => l.hop),
      amountIn: exactIn ? req.amount : amount,
      amountOut: exactIn ? amount : req.amount,
      gas: legs.reduce((sum, l) => sum + l.gas, 0n),
    };
  });
}

/** Whether every pool of a route belongs to one protocol and consecutive
 *  pools trade the same currency (no wrap or unwrap between them). */
export function singleProtocol(route: FoundRoute): Protocol | undefined {
  const [first] = route.hops;
  for (let i = 0; i < route.hops.length; i++) {
    const hop = route.hops[i];
    if (hop.protocol !== first.protocol) return undefined;
    if (
      i > 0 &&
      route.hops[i - 1].tokenOut.toLowerCase() !== hop.tokenIn.toLowerCase()
    )
      return undefined;
  }
  return first.protocol;
}

/**
 * Rank routes the way the app's router does: by what a route delivers
 * once its gas is paid, with the gas priced in the token being counted
 * (the output of an exact-input swap, the input of an exact-output one).
 * Gas is left out when that token has no price against the native
 * currency.
 */
export async function bestRoute(
  module: Swaps,
  sources: RouteSources,
  req: SearchRequest,
  routes: FoundRoute[],
  overheadGas: (route: FoundRoute) => bigint,
  venueName: string,
): Promise<FoundRoute> {
  if (!routes.length) {
    throw new ErrorNotFound(
      `${venueName} has no liquidity path from ${await tokenLabel(module, req.tokenIn)} to ${await tokenLabel(module, req.tokenOut)} on ${chainLabel(req.chainId)}`,
    );
  }
  if (routes.length === 1) return routes[0];

  const exactIn = req.kind === "exactIn";
  const priced = exactIn ? req.tokenOut : req.tokenIn;
  const toToken = await nativePrice(module, sources, req.chainId, priced);
  const client = await module.getClient();
  const gasPrice = toToken ? await client.getGasPrice() : 0n;
  const cost = (route: FoundRoute) =>
    toToken ? toToken((route.gas + overheadGas(route)) * gasPrice) : 0n;

  let best = routes[0];
  let bestScore: bigint | undefined;
  for (const route of routes) {
    const score = exactIn
      ? route.amountOut - cost(route)
      : -(route.amountIn + cost(route));
    if (bestScore === undefined || score > bestScore) {
      best = route;
      bestScore = score;
    }
  }
  return best;
}

/** Converts an amount of the native currency into `token`, or undefined
 *  when there is no route to price it. */
async function nativePrice(
  module: Swaps,
  sources: RouteSources,
  chainId: number,
  token: Address,
): Promise<((wei: bigint) => bigint) | undefined> {
  const wrapped = WRAPPED_NATIVE[chainId];
  if (!wrapped) return undefined;
  if (nodeOf(token, wrapped) === NATIVE) return (wei) => wei;
  // A hundredth of the native currency is enough to read a price.
  const probe = 10n ** 16n;
  const routes = await searchRoutes(
    module,
    sources,
    {
      chainId,
      tokenIn: wrapped,
      tokenOut: token,
      amount: probe,
      kind: "exactIn",
    },
    { maxHops: 2 },
  ).catch(() => []);
  const out = routes.reduce((m, r) => (r.amountOut > m ? r.amountOut : m), 0n);
  if (!out) return undefined;
  return (wei) => (wei * out) / probe;
}
