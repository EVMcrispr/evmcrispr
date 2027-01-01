import type {
  Action,
  CommandReport,
  NodesInterpreters,
  Task,
  TaskReference,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  activeSimMode,
  bytes,
  compactAmount,
  ErrorException,
  encodeAction,
  isContract,
  LONGEST_WAIT_SECONDS,
  lowerFirst,
  openTask,
  phrase,
  reference,
  requireLive,
  tokenAmount,
  tokenMeta,
  utcLabel,
} from "@evmcrispr/sdk";
import {
  buildApprovalActions,
  reserveAllowance,
  reservedAllowance,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex, PublicClient } from "viem";
import {
  encodeFunctionData,
  formatUnits,
  isAddressEqual,
  keccak256,
  maxUint256,
  stringToHex,
  zeroAddress,
} from "viem";
import type Cow from "..";
import { wrappedNative } from "../utils/wrap";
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
  fetchCowQuote,
  orderbookAmount,
  postOrder,
} from "./api";
import type { EthFlowOrder, PlacedOrder } from "./sim";
import { ethFlowAbi } from "./sim";
import { cowOrder } from "./task";
import { OPEN, PRESIGNING } from "./watch";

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
  /** The script goes on once it is filled. */
  waits?: boolean;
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

export function toValidTo(deadline: bigint): number {
  if (deadline <= 0n || deadline > BigInt(MAX_UINT32))
    throw new ErrorException("--deadline must be a positive uint32 timestamp");
  return Number(deadline);
}

/** A quote or a wallet prompt can outlast the order. */
export async function checkDeadline(
  module: Cow,
  validTo: number,
  live?: PublicClient,
) {
  const client = live ?? (await module.getLiveClient());
  if ((await client.getBlock()).timestamp > BigInt(validTo))
    throw new ErrorException(
      "The CoWSwap --deadline has already passed. The order was not posted.",
    );
}

export function checkOrderAmount(amount: bigint, label: string) {
  if (amount <= 0n)
    throw new ErrorException(`${label} must be greater than zero`);
  if (amount > maxUint256)
    throw new ErrorException(`${label} must fit in uint256`);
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

/** The order's title, "CoWSwap 100 WXDAI → GNO", and its tokens if they say
 *  what they are. */
async function orderTitle(module: Cow, req: OrderRequest) {
  const [sell, buy] = await Promise.all([
    tokenMeta(module, req.tokenIn),
    tokenMeta(module, req.tokenOut),
  ]);
  const tokens = sell && buy ? { sell, buy } : undefined;
  const amount = (value: bigint, decimals: number) =>
    compactAmount(formatUnits(value, decimals));
  const title = !tokens
    ? phrase("CoWSwap order")
    : req.kind === "exactIn"
      ? phrase("CoWSwap $amount $sold → $bought", {
          amount: amount(req.amount, tokens.sell.decimals),
          sold: tokens.sell.symbol,
          bought: tokens.buy.symbol,
        })
      : phrase("CoWSwap $sold → $amount $bought", {
          sold: tokens.sell.symbol,
          amount: amount(req.amount, tokens.buy.decimals),
          bought: tokens.buy.symbol,
        });
  return { title, tokens };
}

/** Where a command says what it placed. */
type Says = (name: "order", order: TaskReference) => void;

/** The order's box, and how it goes on once the order is valid: on the
 *  orderbook, until the order ends. It is shown from the start, also when a
 *  batch or a proposal carries its transactions. */
async function orderTask(
  module: Cow,
  report: CommandReport,
  req: OrderRequest,
  output: Says,
) {
  const { title, tokens } = await orderTitle(module, req);
  const task = report.task(title, { showWhenConfirmed: false });
  /** The order is known from here on: the script can name it. */
  const placed = (order: Omit<PlacedOrder, "chainId" | "tokens">) => {
    const made = reference(module, cowOrder, {
      id: order.uid.toLowerCase(),
      title,
      chainId: req.chainId,
      data: { ...order, chainId: req.chainId, tokens },
      value: bytes(order.uid),
    });
    module.placedOrders.set(made.id, made);
    output("order", made);
    return made;
  };
  const follow = (made: TaskReference<PlacedOrder>): Task => {
    const { uid, by } = made.data;
    // In a simulation the orderbook knows nothing of it.
    if (!report.simulation)
      task.link("CoW Explorer", explorerLink(req.chainId, uid));
    task.note(by === "presigned" ? PRESIGNING : OPEN);
    return task.wait(1, {
      ...made.reading(),
      of: made,
      holds: req.waits,
    });
  };
  return { task, placed, follow };
}

/** An order that can stay open for long is not one to wait for. */
async function checkWait(
  module: Cow,
  { waits }: Pick<OrderRequest, "waits">,
  validTo: number,
): Promise<void> {
  if (!waits) return;
  const { timestamp } = await (await module.getClient()).getBlock();
  if (validTo - Number(timestamp) > LONGEST_WAIT_SECONDS)
    throw new ErrorException(
      `the order can stay open until ${utcLabel(validTo)}, too long to wait for: add --async true, or a --deadline within the hour`,
    );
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
  req: Pick<OrderRequest, "tokenIn" | "kind" | "amount">,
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
  const spend =
    orderbookAmount(quote.sellAmount, "sellAmount") +
    orderbookAmount(quote.feeAmount, "feeAmount", true);
  const bought = orderbookAmount(quote.buyAmount, "buyAmount");
  if (spend > maxUint256)
    throw new ErrorException("CoWSwap quoted a total spend exceeding uint256");
  if (req.kind === "exactIn" && spend !== req.amount)
    throw mismatch("a sell amount");
  if (req.kind === "exactOut" && bought !== req.amount)
    throw mismatch("a buy amount");
  if (
    typeof quote.appData !== "string" ||
    !PLAIN_APP_DATA.has(quote.appData.toLowerCase())
  )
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
  const buyToken = req.tokenOut === zeroAddress ? COW_NATIVE_BUY : req.tokenOut;
  const quote = await fetchCowQuote(
    req.chainId,
    {
      sellToken,
      buyToken,
      from,
      receiver: from,
      kind: req.kind === "exactIn" ? "sell" : "buy",
      amount: req.amount,
      validTo: toValidTo(block.timestamp + 1200n),
      signingScheme: await signingSchemeFor(module, from),
    },
    module.context.signal,
  );
  checkQuote(quote, { ...req, tokenIn: sellToken }, buyToken);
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
 * posted: the order is open there until the script makes something of it.
 */
export async function placeOrder(
  module: Cow,
  req: OrderRequest,
  interpreters: NodesInterpreters,
  report: CommandReport,
  output: Says,
): Promise<Task> {
  if (req.tokenIn === zeroAddress) {
    throw new ErrorException(NATIVE_SELL);
  }
  const owner = req.from;
  const signingScheme = await signingSchemeFor(module, owner);
  const simulated = activeSimMode(module) !== null;
  if (signingScheme === "eip712") {
    // The sender signs the order off-chain while the script is built:
    // inside a batch it would be placed before the batch is sent.
    if (interpreters.batchContext) {
      throw new ErrorException(
        `CoWSwap signs and posts an off-chain order and cannot run inside a ${interpreters.batchContext.name}`,
      );
    }
    if ((!interpreters.actionCallback || report.simulation) && !simulated) {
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
  await checkWait(module, req, validTo);
  const buyToken = req.tokenOut === zeroAddress ? COW_NATIVE_BUY : req.tokenOut;
  const quote = await fetchCowQuote(
    req.chainId,
    {
      sellToken: req.tokenIn,
      buyToken,
      from: owner,
      receiver: req.recipient,
      kind: req.kind === "exactIn" ? "sell" : "buy",
      amount: req.amount,
      validTo,
      signingScheme,
    },
    module.context.signal,
  );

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

  const { task, placed, follow } = await orderTask(module, report, req, output);
  const spending = {
    token: req.tokenIn,
    owner,
    spender: COW_VAULT_RELAYER,
  };
  /** The order leaves the allowance untouched until it is filled. */
  const open = (uid: Hex) =>
    reserveAllowance(
      module,
      spending,
      uid,
      order.sellAmount,
      BigInt(order.validTo),
    );
  // Refuses it after an order that sells all there is, approved or not.
  await reservedAllowance(module, spending);
  const approvals = req.skipApproval
    ? []
    : await buildApprovalActions(
        module,
        req.tokenIn,
        owner,
        COW_VAULT_RELAYER,
        order.sellAmount,
      );

  if (signingScheme === "presign") {
    // The order is only valid once the owner, sending the actions below,
    // approves the relayer and pre-signs its uid.
    await checkDeadline(module, validTo);
    if (module.context.dryRun && !report.simulation)
      report.warn(
        "This dry run only prepares the pre-signature. Execute the script to post the order before submitting it.",
      );
    const uid =
      report.simulation || module.context.dryRun
        ? cowOrderUid(req.chainId, order, owner)
        : await postOrder(
            req.chainId,
            order,
            owner,
            "presign",
            owner,
            module.context.signal,
          );
    task
      .send("approve", approvals, { noun: "approval" })
      .send(
        "place the order",
        encodeAction(COW_SETTLEMENT, "setPreSignature(bytes,bool)", [
          uid,
          true,
        ]),
        { noun: "order" },
      );
    await open(uid);
    return follow(placed({ uid, owner, order, validTo, by: "presigned" }));
  }

  // CoW simulates a transfer of the sell token when the order is posted,
  // and rejects an account's order the relayer may not move: its approval
  // is mined before the order is signed.
  await approveNow(module, task, req, approvals, order);
  if (simulated) {
    // Nothing is signed or posted: the order is valid from here on.
    const uid = cowOrderUid(req.chainId, order, owner);
    await open(uid);
    const made = placed({ uid, owner, order, validTo, by: "signed" });
    openTask(made);
    return follow(made);
  }
  const signature = await task.ask(
    "sign the order",
    {
      type: "wallet",
      method: "eth_signTypedData_v4",
      params: [owner, buildOrderTypedData(req.chainId, order)],
    },
    {
      uncounted: true,
      say: (status) => phrase("Signature of the order: $status", { status }),
      still: (live) => checkDeadline(module, validTo, live),
    },
  );
  requireLive(module, "Placing a CoWSwap order");
  const uid = await postOrder(
    req.chainId,
    order,
    owner,
    "eip712",
    signature as Hex,
    module.context.signal,
  );
  await open(uid);
  // Nothing is left to send: the order settles off-chain.
  return follow(placed({ uid, owner, order, validTo, by: "signed" }));
}

/** Sends the approvals an account's order needs and waits for them. The
 *  fill is the step after them. */
async function approveNow(
  module: Cow,
  task: Task,
  req: OrderRequest,
  approvals: Action[],
  order: CowOrder,
): Promise<void> {
  const many = approvals.length;
  const steps = approvals.map((_, i) =>
    i < many - 1
      ? phrase("clear the old allowance")
      : phrase("approve $amount", {
          amount: tokenAmount(req.tokenIn, order.sellAmount),
        }),
  );
  task.plan([...steps, phrase("fill")].map((title) => ({ title })));
  for (const [i, approval] of approvals.entries()) {
    (approval as TransactionAction).chainId = req.chainId;
    await task.ask(steps[i], approval, {
      still: (live) => checkDeadline(module, order.validTo, live),
      failed: (reason) =>
        `The order was not placed. The approval: ${lowerFirst(reason)}`,
      say: (status) =>
        many === 1
          ? status
          : phrase("$turn of $many, $step: $status", {
              turn: i + 1,
              many,
              step: steps[i],
              status,
            }),
    });
  }
}

/**
 * Sell the native token through CoW's EthFlow contract: one call that
 * carries the amount, from an account or a contract alike. EthFlow owns the
 * order, wraps the amount when a solver settles it, and refunds it to the
 * owner if it expires (`invalidateOrder`). Nothing is signed or posted: the
 * orderbook indexes the order from the transaction.
 */
export async function placeEthFlowOrder(
  module: Cow,
  req: OrderRequest,
  report: CommandReport,
  output: Says,
): Promise<Task> {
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
  await checkWait(module, req, validTo);
  const quote = await fetchCowQuote(
    req.chainId,
    {
      sellToken: wrapped,
      buyToken: req.tokenOut,
      from: req.from,
      receiver: req.recipient,
      kind: "sell",
      amount: req.amount,
      validTo,
      signingScheme: "eip1271",
      onchainOrder: true,
    },
    module.context.signal,
  );
  checkQuote(quote, { ...req, tokenIn: wrapped }, req.tokenOut);
  await checkDeadline(module, validTo);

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
  const ethFlowOrder: EthFlowOrder = {
    buyToken: req.tokenOut,
    receiver: req.recipient,
    sellAmount: req.amount,
    buyAmount: req.limit,
    appData: quote.appData as Hex,
    feeAmount: 0n,
    validTo,
    partiallyFillable: false,
    quoteId: quote.id ?? 0n,
  };
  const action: TransactionAction = {
    to: ETH_FLOW,
    data: encodeFunctionData({
      abi: ethFlowAbi,
      functionName: "createOrder",
      args: [ethFlowOrder],
    }),
    value: req.amount,
  };

  const { task, placed, follow } = await orderTask(module, report, req, output);
  task.send("place the order", action, { noun: "order" });
  return follow(
    placed({
      uid,
      owner: ETH_FLOW,
      order,
      validTo,
      by: "ethFlow",
      ethFlow: { owner: req.from, order: ethFlowOrder },
    }),
  );
}
