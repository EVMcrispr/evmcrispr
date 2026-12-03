import type {
  Action,
  NodesInterpreters,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  compactAmount,
  ErrorException,
  encodeAction,
  tokenMeta,
} from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import {
  encodeFunctionData,
  formatUnits,
  isAddressEqual,
  keccak256,
  parseAbi,
  stringToHex,
  zeroAddress,
} from "viem";
import type Cow from "..";
import { buildApprovalActions } from "../utils/approval";
import { activeSimMode } from "../utils/sim";
import { isContract, wrappedNative } from "../utils/wrap";
import type { CowOrder, CowQuote, CowSigningScheme } from "./api";
import {
  buildOrderTypedData,
  COW_NATIVE_BUY,
  COW_NETWORKS,
  COW_SETTLEMENT,
  COW_VAULT_RELAYER,
  cowOrderUid,
  ETH_FLOW,
  explorerLink,
  fetchCowOrder,
  fetchCowQuote,
  postOrder,
} from "./api";
import { registerSimCowSolver, simCowFill } from "./sim";
import { watchCowOrder } from "./watch";

/** An order to place: the amounts, bounds and recipient are all known when
 *  the script is built. */
export interface OrderRequest {
  chainId: number;
  /** The zero address never sells; it buys the native currency. */
  tokenIn: Address;
  tokenOut: Address;
  /** Base units of tokenIn (sell) or tokenOut (buy). */
  amount: bigint;
  kind: "exactIn" | "exactOut";
  /** The order's owner. */
  from: Address;
  /** Minimum output (sell) or maximum input (buy). */
  limit: bigint;
  recipient: Address;
  /** Unix timestamp the order is valid until. */
  deadline: bigint;
  /** Whether --deadline gave it, or the command's default did. */
  deadlineGiven?: boolean;
  /** --no-approve: the owner has approved the relayer itself. */
  skipApproval?: boolean;
}

export interface OrderPlan {
  /** The CoW vault relayer, for the command to approve for the sell token
   *  in its actions; absent when nothing is left to approve. */
  approvalTarget?: Address;
  approvalAmount?: bigint;
  actions: Action[];
  /** Called with all the order's actions, approval included, to open the
   *  box that follows the order. */
  follow(actions: Action[]): void;
}

export interface OrderQuote {
  amountIn: bigint;
  amountOut: bigint;
}

const MAX_UINT32 = 0xffffffff;

/** A pre-signed order's default lifetime: its owner (a Safe collecting
 *  signatures, a DAO voting) may make it valid long after it is placed.
 *  The orderbook sets no maximum for pre-signed orders. */
const PRESIGN_VALIDITY = 7n * 24n * 3600n;

function toValidTo(deadline: bigint): number {
  return deadline > BigInt(MAX_UINT32) ? MAX_UINT32 : Number(deadline);
}

/** A contract owner (a Safe, a DAO, a smart wallet) cannot sign the order:
 *  it pre-signs it on-chain instead. An EIP-7702-delegated EOA (code
 *  0xef0100…) still signs as an EOA. */
export async function signingSchemeFor(
  module: Cow,
  owner: Address,
): Promise<CowSigningScheme> {
  return (await isContract(await module.getClient(), owner))
    ? "presign"
    : "eip712";
}

/**
 * Opens the order's box once the swap's actions are known: titled with
 * what it trades ("CoWSwap 100 WXDAI → GNO"), following the approval and
 * any pre-signature, then the orderbook until the order ends.
 */
async function orderBox(
  module: Cow,
  interpreters: NodesInterpreters,
  req: OrderRequest,
  order: CowOrder,
  uid: Hex,
  {
    presign,
    posted,
    onchain = false,
  }: { presign: boolean; posted: boolean; onchain?: boolean },
): Promise<(actions: Action[]) => void> {
  const [sell, buy] = await Promise.all([
    tokenMeta(module, req.tokenIn),
    tokenMeta(module, req.tokenOut),
  ]);
  const tokens = sell && buy ? { sell, buy } : undefined;
  const amount = (value: bigint, decimals: number) =>
    compactAmount(formatUnits(value, decimals));
  const title = !tokens
    ? `CoWSwap order ${uid.slice(0, 10)}…`
    : req.kind === "exactIn"
      ? `CoWSwap ${amount(req.amount, tokens.sell.decimals)} ${tokens.sell.symbol} → ${tokens.buy.symbol}`
      : `CoWSwap ${tokens.sell.symbol} → ${amount(req.amount, tokens.buy.decimals)} ${tokens.buy.symbol}`;
  return (actions) => {
    const box = interpreters.box?.({
      title,
      detail: presign
        ? "Waiting for its owner to pre-sign it"
        : "Open, waiting for a solver",
      follows: actions,
      ...(posted
        ? { links: { "CoW Explorer": explorerLink(req.chainId, uid) } }
        : {}),
    });
    box?.watch((watch) =>
      watchCowOrder(box, watch, {
        read: () => fetchCowOrder(req.chainId, uid, { onchain }),
        presign,
        failure: onchain
          ? "Not placed"
          : presign
            ? "Not pre-signed"
            : "Approval failed",
        validTo: order.validTo,
        order,
        tokens,
      }),
    );
  };
}

/** App data an order may carry: none, or the empty document the orderbook
 *  fills in when a quote asks for none. Anything else could add hooks the
 *  settlement would run with the order. */
const PLAIN_APP_DATA = new Set([
  `0x${"00".repeat(32)}`,
  keccak256(stringToHex("{}")),
]);

/** The quote answers the order asked for, or the order is not placed. */
export function checkQuote(
  quote: CowQuote,
  req: OrderRequest,
  buyToken: Address,
) {
  const mismatch = (what: string) =>
    new ErrorException(
      `the CoWSwap orderbook quoted ${what} other than the order asked for; the order was not placed`,
    );
  if (!isAddressEqual(quote.sellToken, req.tokenIn))
    throw mismatch("a sell token");
  if (!isAddressEqual(quote.buyToken, buyToken)) throw mismatch("a buy token");
  if (quote.kind !== (req.kind === "exactIn" ? "sell" : "buy"))
    throw mismatch("an order kind");
  if (
    req.kind === "exactIn" &&
    BigInt(quote.sellAmount) + BigInt(quote.feeAmount) !== req.amount
  )
    throw mismatch("a sell amount");
  if (req.kind === "exactOut" && BigInt(quote.buyAmount) !== req.amount)
    throw mismatch("a buy amount");
  if (!PLAIN_APP_DATA.has(quote.appData.toLowerCase()))
    throw mismatch("app data");
}

export const supportsChain = (chainId: number) => chainId in COW_NETWORKS;

const NATIVE_SELL =
  "CoWSwap orders sell an ERC-20; the native token is wrapped before an order is placed";

/** What CoW's orderbook quotes for an order, its fee included. */
export async function quoteOrder(
  module: Cow,
  req: Pick<
    OrderRequest,
    "chainId" | "tokenIn" | "tokenOut" | "amount" | "kind"
  > & {
    from?: Address;
  },
): Promise<OrderQuote> {
  // The native token is priced as its wrapped token, which an order sells.
  const sellToken =
    req.tokenIn === zeroAddress ? wrappedNative(req.chainId) : req.tokenIn;
  const from = req.from ?? (await module.getConnectedAccount(true));
  const client = await module.getClient();
  const block = await client.getBlock();
  const quote = await fetchCowQuote(req.chainId, {
    sellToken,
    buyToken: req.tokenOut === zeroAddress ? COW_NATIVE_BUY : req.tokenOut,
    from,
    receiver: from,
    kind: req.kind === "exactIn" ? "sell" : "buy",
    amount: req.amount,
    validTo: toValidTo(block.timestamp + 1200n),
    signingScheme: await signingSchemeFor(module, from),
  });
  // The fee is taken from the sell side, so the total spend is
  // sellAmount + feeAmount for both order kinds.
  return {
    amountIn: BigInt(quote.sellAmount) + BigInt(quote.feeAmount),
    amountOut: BigInt(quote.buyAmount),
  };
}

/**
 * Place an order: an account signs it now and it is posted; a contract
 * owner pre-signs it with the actions returned. Inside sim:fork nothing is
 * posted, and the fork's stand-in solver fills the order at its limit.
 */
export async function placeOrder(
  module: Cow,
  req: OrderRequest,
  interpreters: NodesInterpreters,
): Promise<OrderPlan> {
  if (req.tokenIn === zeroAddress) {
    throw new ErrorException(NATIVE_SELL);
  }
  const owner = req.from;
  const signingScheme = await signingSchemeFor(module, owner);
  const simulated = activeSimMode(module) !== null;
  const { actionCallback } = interpreters;
  if (signingScheme === "eip712") {
    // The sender signs the order off-chain while the script is built:
    // inside a batch it would be placed before the batch is sent.
    if (interpreters.batchContext) {
      throw new ErrorException(
        `CoWSwap signs and posts an off-chain order and cannot run inside a ${interpreters.batchContext.name}`,
      );
    }
    if (!actionCallback && !simulated) {
      throw new ErrorException(
        "CoWSwap orders require an execution context with wallet access",
      );
    }
  }

  const validTo = toValidTo(
    signingScheme === "presign" && !req.deadlineGiven
      ? (await (await module.getClient()).getBlock()).timestamp +
          PRESIGN_VALIDITY
      : req.deadline,
  );
  const buyToken = req.tokenOut === zeroAddress ? COW_NATIVE_BUY : req.tokenOut;
  const quote = await fetchCowQuote(req.chainId, {
    sellToken: req.tokenIn,
    buyToken,
    from: owner,
    receiver: req.recipient,
    kind: req.kind === "exactIn" ? "sell" : "buy",
    amount: req.amount,
    validTo,
    signingScheme,
  });

  checkQuote(quote, req, buyToken);
  // Orders must carry feeAmount 0 with the quoted fee folded into the
  // sell side; the limit provides our own slippage protection. Every
  // field the owner signs comes from the request: the quote only supplies
  // the app data, and only one that carries no hooks.
  const order: CowOrder = {
    sellToken: req.tokenIn,
    buyToken,
    receiver: req.recipient,
    sellAmount: req.kind === "exactIn" ? req.amount : req.limit,
    buyAmount: req.kind === "exactIn" ? req.limit : req.amount,
    validTo,
    appData: quote.appData,
    feeAmount: 0n,
    kind: req.kind === "exactIn" ? "sell" : "buy",
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
  };

  if (simulated) {
    // Nothing is signed or posted: the fork's stand-in solver fills the
    // order at its limit once it is valid (see lib/cowSim).
    const sim = {
      chainId: req.chainId,
      uid: cowOrderUid(req.chainId, order, owner),
      owner,
      order,
    };
    const approval = {
      approvalTarget: COW_VAULT_RELAYER,
      approvalAmount: order.sellAmount,
    };
    const follow = await orderBox(module, interpreters, req, order, sim.uid, {
      presign: signingScheme === "presign",
      posted: false,
    });
    if (signingScheme === "presign") {
      module.simCowOrders.set(sim.uid.toLowerCase(), sim);
      registerSimCowSolver(module);
      return {
        ...approval,
        follow,
        actions: [
          encodeAction(COW_SETTLEMENT, "setPreSignature(bytes,bool)", [
            sim.uid,
            true,
          ]),
        ],
      };
    }
    // An account's order is valid once signed; the fill follows its
    // approval, as the swap cannot be inside a batch.
    return {
      ...approval,
      follow,
      actions: await simCowFill(module, sim, { standInSignature: true }),
    };
  }

  if (signingScheme === "presign") {
    // The order is posted now but only valid once the owner, sending
    // the actions below, approves the relayer and pre-signs its uid.
    const uid = cowOrderUid(req.chainId, order, owner);
    const posted = await postOrder(req.chainId, order, owner, "presign", owner);
    if (posted.toLowerCase() !== uid.toLowerCase()) {
      throw new ErrorException(
        `the CoWSwap orderbook answered ${posted}, which is not the uid of the order to pre-sign (${uid})`,
      );
    }
    return {
      approvalTarget: COW_VAULT_RELAYER,
      approvalAmount: order.sellAmount,
      follow: await orderBox(module, interpreters, req, order, uid, {
        presign: true,
        posted: true,
      }),
      actions: [
        encodeAction(COW_SETTLEMENT, "setPreSignature(bytes,bool)", [
          uid,
          true,
        ]),
      ],
    };
  }

  // CoW simulates a transfer of the sell token when the order is posted,
  // and rejects an account's order the relayer may not move: its approval
  // is sent, and mined, before the order is signed.
  if (!req.skipApproval)
    await approveBeforePosting(module, actionCallback!, req, order.sellAmount);

  const signature = (await actionCallback!({
    type: "wallet",
    method: "eth_signTypedData_v4",
    params: [owner, buildOrderTypedData(req.chainId, order)],
  })) as `0x${string}`;

  const orderUid = await postOrder(
    req.chainId,
    order,
    owner,
    "eip712",
    signature,
  );
  // Nothing is left to send: the approval is mined and the order settles
  // off-chain.
  return {
    follow: await orderBox(module, interpreters, req, order, orderUid as Hex, {
      presign: false,
      posted: true,
    }),
    actions: [],
  };
}

/** Sends the relayer approval an account's order needs and waits for it to
 *  be mined. Nothing is sent when the allowance already covers it. */
async function approveBeforePosting(
  module: Cow,
  actionCallback: NonNullable<NodesInterpreters["actionCallback"]>,
  req: OrderRequest,
  amount: bigint,
): Promise<void> {
  const approvals = await buildApprovalActions(
    module,
    req.tokenIn,
    req.from,
    COW_VAULT_RELAYER,
    amount,
  );
  for (const approval of approvals) {
    const tx = { ...(approval as TransactionAction), chainId: req.chainId };
    const result = await actionCallback(tx);
    const receipt =
      typeof result === "string"
        ? await (await module.getClient()).waitForTransactionReceipt({
            hash: result as Hex,
          })
        : (result as { status?: string } | undefined);
    if (receipt?.status !== "success")
      throw new ErrorException(
        "the relayer approval was not confirmed, so the order was not posted: CoW rejects an order the relayer may not move",
      );
  }
}

const ethFlowAbi = parseAbi([
  "struct EthFlowOrder { address buyToken; address receiver; uint256 sellAmount; uint256 buyAmount; bytes32 appData; uint256 feeAmount; uint32 validTo; bool partiallyFillable; int64 quoteId; }",
  "function createOrder(EthFlowOrder order) payable returns (bytes32)",
]);

/**
 * Sell the native token through CoW's EthFlow contract: one call that
 * carries the amount, from an account or a contract alike. EthFlow owns the
 * order, wraps the amount when a solver settles it, and refunds it to the
 * owner if it expires (`invalidateOrder`). Nothing is signed or posted: the
 * orderbook indexes the order from the transaction. Inside sim:fork the
 * stand-in solver fills it once the call has run.
 */
export async function placeEthFlowOrder(
  module: Cow,
  req: OrderRequest,
  interpreters: NodesInterpreters,
): Promise<OrderPlan> {
  if (req.kind !== "exactIn" || req.tokenIn !== zeroAddress)
    throw new ErrorException("EthFlow only sells the native token");
  if (req.tokenOut === zeroAddress)
    throw new ErrorException("<tokenIn> and <tokenOut> are the same token");
  const wrapped = wrappedNative(req.chainId);
  const contract = await isContract(await module.getClient(), req.from);
  const validTo = toValidTo(
    contract && !req.deadlineGiven
      ? (await (await module.getClient()).getBlock()).timestamp +
          PRESIGN_VALIDITY
      : req.deadline,
  );
  const quote = await fetchCowQuote(req.chainId, {
    sellToken: wrapped,
    buyToken: req.tokenOut,
    from: req.from,
    receiver: req.recipient,
    kind: "sell",
    amount: req.amount,
    validTo,
    signingScheme: "eip1271",
    onchainOrder: true,
  });
  checkQuote(quote, { ...req, tokenIn: wrapped }, req.tokenOut);

  // The order the settlement sees: EthFlow sells the wrapped token, owns
  // the order, and keeps the owner's deadline to itself.
  const order: CowOrder = {
    sellToken: wrapped,
    buyToken: req.tokenOut,
    receiver: req.recipient,
    sellAmount: req.amount,
    buyAmount: req.limit,
    validTo: MAX_UINT32,
    appData: quote.appData,
    feeAmount: 0n,
    kind: "sell",
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
  };
  const uid = cowOrderUid(req.chainId, order, ETH_FLOW);
  const action: TransactionAction = {
    to: ETH_FLOW,
    data: encodeFunctionData({
      abi: ethFlowAbi,
      functionName: "createOrder",
      args: [
        {
          buyToken: req.tokenOut,
          receiver: req.recipient,
          sellAmount: req.amount,
          buyAmount: req.limit,
          appData: quote.appData as Hex,
          feeAmount: 0n,
          validTo,
          partiallyFillable: false,
          quoteId: BigInt(quote.id ?? 0),
        },
      ],
    }),
    value: req.amount,
  };

  const simulated = activeSimMode(module) !== null;
  if (simulated) {
    module.simCowOrders.set(uid.toLowerCase(), {
      chainId: req.chainId,
      uid,
      owner: ETH_FLOW,
      order,
      ethFlow: { owner: req.from },
    });
    registerSimCowSolver(module);
  }
  return {
    actions: [action],
    follow: await orderBox(
      module,
      interpreters,
      req,
      { ...order, validTo },
      uid,
      { presign: false, posted: !simulated, onchain: true },
    ),
  };
}
