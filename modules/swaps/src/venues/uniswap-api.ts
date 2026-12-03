import { ErrorException, tokenAmountFormatter } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import { zeroAddress } from "viem";
import type Swaps from "..";
import type { Quote, QuoteRequest, VenueAdapter } from "./types";
import { requireConcreteSwap } from "./types";

/**
 * Uniswap's Trading API, the router behind the Uniswap app: it routes over
 * V2, V3 and V4 pools and can split an order between routes. Its swaps are
 * the classic kind only (a UniswapX order would need a signature), with
 * Permit2 turned off: the swapper approves the API's proxy, which pulls the
 * tokens and runs the Universal Router, so a Safe or any other contract can
 * swap through it. It quotes against the live chain, like Delora.
 */

const BASE_URL = "https://trade-api.gateway.uniswap.org/v1";

// Chains the API routes that EVMcrispr covers.
const CHAINS = new Set([1, 10, 137, 8453, 42161]);

const DEFAULT_QUOTE_SLIPPAGE = 0.5;

interface ApiQuote {
  input: { amount: string; maximumAmount?: string };
  output: { amount: string; minimumAmount?: string };
}

interface QuoteResponse {
  routing: string;
  quote: ApiQuote;
}

interface SwapResponse {
  swap: { to: Address; data: Hex; value?: string };
}

async function post<T>(module: Swaps, path: string, body: unknown): Promise<T> {
  const apiKey = module.getConfigBinding("uniswapApiKey");
  if (!apiKey)
    throw new ErrorException(
      "UniswapAPI needs an API key: set $swaps:uniswapApiKey to a key from the Uniswap developer portal (developers.uniswap.org)",
    );
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        "x-api-key": String(apiKey),
        "content-type": "application/json",
        accept: "application/json",
        // Approve-then-swap through the API's proxy: no Permit2 signature.
        "x-permit2-disabled": "true",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new ErrorException(
      `UniswapAPI request failed: ${err instanceof Error ? err.message : err}`,
    );
  }
  if (!res.ok) {
    const text = await res.text();
    let detail = text.slice(0, 200);
    try {
      detail = JSON.parse(text).detail ?? detail;
    } catch {}
    throw new ErrorException(
      `UniswapAPI ${path.slice(1)} failed (HTTP ${res.status}): ${detail}`,
    );
  }
  return res.json() as Promise<T>;
}

async function fetchQuote(
  module: Swaps,
  req: QuoteRequest & { slippage: number; recipient?: Address },
): Promise<ApiQuote & { raw: unknown }> {
  const swapper = req.from ?? zeroAddress;
  const response = await post<QuoteResponse & { quote: unknown }>(
    module,
    "/quote",
    {
      type: req.kind === "exactIn" ? "EXACT_INPUT" : "EXACT_OUTPUT",
      amount: req.amount.toString(),
      tokenInChainId: req.chainId,
      tokenOutChainId: req.chainId,
      // The API takes the zero address for the native currency.
      tokenIn: req.tokenIn,
      tokenOut: req.tokenOut,
      swapper,
      ...(req.recipient && req.recipient.toLowerCase() !== swapper.toLowerCase()
        ? { recipient: req.recipient }
        : {}),
      slippageTolerance: req.slippage,
      routingPreference: "BEST_PRICE",
      protocols: ["V2", "V3", "V4"],
    },
  );
  // WRAP and UNWRAP are classic transactions too; anything else is an
  // order that needs a signature.
  if (!["CLASSIC", "WRAP", "UNWRAP"].includes(response.routing))
    throw new ErrorException(
      `UniswapAPI answered with a ${response.routing} order, which needs a signature; only on-chain swaps run here`,
    );
  return { ...response.quote, raw: response.quote };
}

/** The tolerance, in percent to two decimals, that keeps a quote's bound
 *  within the swap's: rounded down, so the API's bound is never looser. */
function toleranceFor(quoted: bigint, limit: bigint, exactIn: boolean) {
  if (quoted === 0n) return 0;
  const room = exactIn ? quoted - limit : limit - quoted;
  if (room <= 0n) return 0;
  return Number((room * 10_000n) / quoted) / 100;
}

const uniswapApi: VenueAdapter = {
  name: "UniswapAPI",
  kind: "api",
  supportsExactOut: true,
  supports: (chainId) => CHAINS.has(chainId),

  async quote(module, req): Promise<Quote> {
    const quote = await fetchQuote(module, {
      ...req,
      slippage: DEFAULT_QUOTE_SLIPPAGE,
    });
    return {
      amountIn: BigInt(quote.input.amount),
      amountOut: BigInt(quote.output.amount),
    };
  },

  async buildSwap(module, req) {
    requireConcreteSwap(req);
    const r = req;
    const exactIn = r.kind === "exactIn";
    // Quote at the default tolerance, then again at the one that keeps the
    // API's bound within the swap's own --min/--max.
    const first = await fetchQuote(module, {
      ...r,
      slippage: DEFAULT_QUOTE_SLIPPAGE,
      recipient: r.recipient,
    });
    const quoted = BigInt(exactIn ? first.output.amount : first.input.amount);
    const quote = await fetchQuote(module, {
      ...r,
      slippage: toleranceFor(quoted, r.limit, exactIn),
      recipient: r.recipient,
    });
    const bound = BigInt(
      (exactIn ? quote.output.minimumAmount : quote.input.maximumAmount) ??
        (exactIn ? quote.output.amount : quote.input.amount),
    );
    if (exactIn ? bound < r.limit : bound > r.limit) {
      const token = exactIn ? r.tokenOut : r.tokenIn;
      const fmt = await tokenAmountFormatter(module, token);
      throw new ErrorException(
        exactIn
          ? `UniswapAPI cannot guarantee ${fmt(r.limit)}: its best route now pays ${fmt(BigInt(quote.output.amount))}; lower --min/--slippage or pick another venue with --using`
          : `UniswapAPI cannot buy within ${fmt(r.limit)}: its best route now asks ${fmt(BigInt(quote.input.amount))}; raise --max/--slippage or pick another venue with --using`,
      );
    }

    const { swap } = await post<SwapResponse>(module, "/swap", {
      quote: quote.raw,
      deadline: Number(r.deadline),
    });
    const value = BigInt(swap.value ?? 0);
    const nativeIn = r.tokenIn === zeroAddress;
    return {
      // With Permit2 off, the swap's target (the API's proxy) is also the
      // spender of the input token.
      ...(nativeIn
        ? {}
        : {
            approvalTarget: swap.to,
            approvalAmount: exactIn ? r.amount : r.limit,
          }),
      actions: [
        {
          to: swap.to,
          data: swap.data,
          ...(value > 0n ? { value } : {}),
        },
      ],
    };
  },
};

export default uniswapApi;
