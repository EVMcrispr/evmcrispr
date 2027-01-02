import { chainLabel, ErrorException, mapJsonNumbers } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import { concat, encodePacked, hashTypedData, maxUint256 } from "viem";
import type { CowOrderReading } from "./watch";

export const COW_SETTLEMENT: Address =
  "0x9008D19f58AAbD9eD0D60971565AA8510560ab41";
export const COW_VAULT_RELAYER: Address =
  "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
/** CoW's EthFlow contract: it holds the native token an order sells and
 *  owns the order (EIP-1271), the same address on every chain CoW serves
 *  (code, wrapped token and settlement checked on each). */
export const ETH_FLOW: Address = "0xbA3cB449bD2B4ADddBc894D8697F5170800EAdeC";
/** Order sentinel for buying the native token (the settlement unwraps). */
export const COW_NATIVE_BUY: Address =
  "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

/** Orderbook network slugs per chain id. */
export const COW_NETWORKS: Record<number, string> = {
  1: "mainnet",
  100: "xdai",
  137: "polygon",
  8453: "base",
  42161: "arbitrum_one",
};

/** How the owner authorises an order: an EIP-712 signature from an EOA, or
 *  `setPreSignature` on the settlement sent by the owner itself, which is
 *  how a contract (a Safe, a DAO) places one. */
export type CowSigningScheme = "eip712" | "presign";

const ZERO_APP_DATA =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

export interface CowQuote {
  /** The orderbook's id for the quote, which an EthFlow order cites. */
  id?: bigint;
  sellToken: Address;
  buyToken: Address;
  receiver: Address;
  sellAmount: string;
  buyAmount: string;
  validTo: number;
  appData: string;
  feeAmount: string;
  kind: "sell" | "buy";
  partiallyFillable: boolean;
  sellTokenBalance: string;
  buyTokenBalance: string;
}

/** The final order: quote fields with the fee folded into sellAmount
 *  (CoW rejects orders with a nonzero feeAmount) and our own limit. */
export interface CowOrder {
  sellToken: Address;
  buyToken: Address;
  receiver: Address;
  sellAmount: bigint;
  buyAmount: bigint;
  validTo: number;
  appData: string;
  feeAmount: bigint;
  kind: "sell" | "buy";
  partiallyFillable: boolean;
  sellTokenBalance: string;
  buyTokenBalance: string;
}

function baseUrl(chainId: number): string {
  const network = COW_NETWORKS[chainId];
  if (!network) {
    throw new ErrorException(
      `CoWSwap is not available on ${chainLabel(chainId)}`,
    );
  }
  return `https://api.cow.fi/${network}/api/v1`;
}

function requestSignal(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(30_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function post(
  url: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(url, {
      signal: requestSignal(signal),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    signal?.throwIfAborted();
    throw new ErrorException(
      `CoWSwap request failed: ${err instanceof Error ? err.message : err}`,
    );
  }
}

export async function fetchCowQuote(
  chainId: number,
  params: {
    sellToken: Address;
    buyToken: Address;
    from: Address;
    receiver: Address;
    kind: "sell" | "buy";
    amount: bigint;
    validTo: number;
    /** eip1271 with `onchainOrder` is an EthFlow order's quote. */
    signingScheme: CowSigningScheme | "eip1271";
    onchainOrder?: boolean;
  },
  signal?: AbortSignal,
): Promise<CowQuote> {
  const res = await post(
    `${baseUrl(chainId)}/quote`,
    {
      sellToken: params.sellToken,
      buyToken: params.buyToken,
      from: params.from,
      receiver: params.receiver,
      kind: params.kind,
      ...(params.kind === "sell"
        ? { sellAmountBeforeFee: params.amount.toString() }
        : { buyAmountAfterFee: params.amount.toString() }),
      validTo: params.validTo,
      signingScheme: params.signingScheme,
      ...(params.onchainOrder
        ? { onchainOrder: true, verificationGasLimit: 0 }
        : {}),
    },
    signal,
  );
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    throw new ErrorException(
      `CoWSwap quote failed (HTTP ${res.status}): ${body}`,
    );
  }
  const raw = await res.text();
  const { quote, id } = JSON.parse(raw) as { quote: CowQuote; id?: unknown };
  if (id == null) return { ...quote, id: undefined };
  // EthFlow takes an int64. Read the original decimal token, before
  // JSON.parse rounds anything wider than a JS safe integer.
  const exact = JSON.parse(mapJsonNumbers(raw, (n) => JSON.stringify(n))).id;
  if (
    typeof exact !== "string" ||
    !/^-?\d{1,19}$/.test(exact) ||
    BigInt.asIntN(64, BigInt(exact)) !== BigInt(exact)
  )
    throw new ErrorException("CoWSwap returned an invalid quote id");
  return { ...quote, id: BigInt(exact) };
}

const ORDER_TYPES = {
  Order: [
    { name: "sellToken", type: "address" },
    { name: "buyToken", type: "address" },
    { name: "receiver", type: "address" },
    { name: "sellAmount", type: "uint256" },
    { name: "buyAmount", type: "uint256" },
    { name: "validTo", type: "uint32" },
    { name: "appData", type: "bytes32" },
    { name: "feeAmount", type: "uint256" },
    { name: "kind", type: "string" },
    { name: "partiallyFillable", type: "bool" },
    { name: "sellTokenBalance", type: "string" },
    { name: "buyTokenBalance", type: "string" },
  ],
} as const;

function orderDomain(chainId: number) {
  return {
    name: "Gnosis Protocol",
    version: "v2",
    chainId,
    verifyingContract: COW_SETTLEMENT,
  } as const;
}

export function buildOrderTypedData(chainId: number, order: CowOrder): string {
  return JSON.stringify({
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      ...ORDER_TYPES,
    },
    primaryType: "Order",
    domain: orderDomain(chainId),
    message: {
      sellToken: order.sellToken,
      buyToken: order.buyToken,
      receiver: order.receiver,
      sellAmount: order.sellAmount.toString(),
      buyAmount: order.buyAmount.toString(),
      validTo: order.validTo,
      appData: order.appData || ZERO_APP_DATA,
      feeAmount: order.feeAmount.toString(),
      kind: order.kind,
      partiallyFillable: order.partiallyFillable,
      sellTokenBalance: order.sellTokenBalance,
      buyTokenBalance: order.buyTokenBalance,
    },
  });
}

/** The uid the settlement knows an order by: its EIP-712 digest, its owner
 *  and its validTo. Computed here so what a contract pre-signs is the order
 *  it was shown, whatever the orderbook answers. */
export function cowOrderUid(
  chainId: number,
  order: CowOrder,
  owner: Address,
): Hex {
  const digest = hashTypedData({
    domain: orderDomain(chainId),
    types: ORDER_TYPES,
    primaryType: "Order",
    message: {
      ...order,
      appData: (order.appData || ZERO_APP_DATA) as Hex,
      sellTokenBalance: order.sellTokenBalance,
      buyTokenBalance: order.buyTokenBalance,
    },
  });
  return concat([
    digest,
    encodePacked(["address", "uint32"], [owner, order.validTo]),
  ]);
}

export async function postOrder(
  chainId: number,
  order: CowOrder,
  from: Address,
  signingScheme: CowSigningScheme,
  /** The EIP-712 signature; a pre-signed order carries its owner's address. */
  signature: Hex,
  signal?: AbortSignal,
): Promise<Hex> {
  const uid = cowOrderUid(chainId, order, from);
  const res = await post(
    `${baseUrl(chainId)}/orders`,
    {
      sellToken: order.sellToken,
      buyToken: order.buyToken,
      receiver: order.receiver,
      sellAmount: order.sellAmount.toString(),
      buyAmount: order.buyAmount.toString(),
      validTo: order.validTo,
      appData: order.appData || ZERO_APP_DATA,
      feeAmount: order.feeAmount.toString(),
      kind: order.kind,
      partiallyFillable: order.partiallyFillable,
      sellTokenBalance: order.sellTokenBalance,
      buyTokenBalance: order.buyTokenBalance,
      signingScheme,
      signature,
      from,
    },
    signal,
  );
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    throw new ErrorException(
      `CoWSwap order rejected (HTTP ${res.status}): ${body}`,
    );
  }
  const posted: unknown = await res.json();
  if (typeof posted !== "string" || posted.toLowerCase() !== uid.toLowerCase())
    throw new ErrorException(
      signingScheme === "presign"
        ? `The CoWSwap orderbook response is not the uid of the order to pre-sign (${uid})`
        : `The CoWSwap orderbook response is not the uid of the order signed. Check ${uid} before retrying, as it may already be active.`,
    );
  return uid;
}

/** Amounts on the wire are decimal strings, including for very small fills. */
export function orderbookAmount(
  raw: unknown,
  field: string,
  allowZero = false,
): bigint {
  if (typeof raw === "string" && /^\d{1,78}$/.test(raw)) {
    const n = BigInt(raw);
    if (n <= maxUint256 && (allowZero || n > 0n)) return n;
  }
  throw new ErrorException(`CoWSwap returned an invalid ${field}`);
}

/** An order's status and what it executed, as the orderbook reports it. */
export async function fetchCowOrder(
  chainId: number,
  uid: string,
  /** An order placed on-chain: the orderbook lists it once it has indexed
   *  the transaction, and until then it is open. */
  { onchain = false, signal }: { onchain?: boolean; signal?: AbortSignal } = {},
): Promise<CowOrderReading> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl(chainId)}/orders/${uid}`, {
      headers: { Accept: "application/json" },
      signal: requestSignal(signal),
    });
  } catch (err) {
    signal?.throwIfAborted();
    throw new ErrorException(
      `CoWSwap request failed: ${err instanceof Error ? err.message : err}`,
    );
  }
  if (res.status === 404 && onchain)
    return { status: "open", executedSellAmount: 0n, executedBuyAmount: 0n };
  if (!res.ok)
    throw new ErrorException(
      `CoWSwap order lookup failed (HTTP ${res.status}): ${(await res.text()).slice(0, 200)}`,
    );
  const body = (await res.json()) as {
    uid?: unknown;
    status: CowOrderReading["status"];
    executedSellAmount: unknown;
    executedBuyAmount: unknown;
  };
  if (
    body?.uid !== undefined &&
    (typeof body.uid !== "string" ||
      body.uid.toLowerCase() !== uid.toLowerCase())
  )
    throw new ErrorException("CoWSwap returned a different order uid");
  if (
    ![
      "presignaturePending",
      "open",
      "fulfilled",
      "cancelled",
      "expired",
    ].includes(body?.status)
  )
    throw new ErrorException("CoWSwap returned an invalid order status");
  const allowZero = body.status !== "fulfilled";
  return {
    status: body.status,
    executedSellAmount: orderbookAmount(
      body.executedSellAmount,
      "executedSellAmount",
      allowZero,
    ),
    executedBuyAmount: orderbookAmount(
      body.executedBuyAmount,
      "executedBuyAmount",
      allowZero,
    ),
  };
}

const EXPLORER_PREFIXES: Record<number, string> = {
  1: "",
  100: "gc/",
  137: "pol/",
  8453: "base/",
  42161: "arb1/",
};

export function explorerLink(chainId: number, orderUid: string): string {
  return `https://explorer.cow.fi/${EXPLORER_PREFIXES[chainId] ?? ""}orders/${orderUid}`;
}

/** The orders a settlement transaction filled. */
export function explorerTxLink(chainId: number, txHash: string): string {
  return `https://explorer.cow.fi/${EXPLORER_PREFIXES[chainId] ?? ""}tx/${txHash}?tab=orders`;
}

/** Every order an owner placed, TWAP parts included. */
export function explorerAddressLink(chainId: number, address: string): string {
  return `https://explorer.cow.fi/${EXPLORER_PREFIXES[chainId] ?? ""}address/${address}`;
}
