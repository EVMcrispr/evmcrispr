import type { Action, Module, Relay, TaskReference } from "@evmcrispr/sdk";
import { addNative, addToken, defineRelay, openTask } from "@evmcrispr/sdk";
import { releaseAllowance } from "@evmcrispr/sdk/onchain";
import type { Address, Hex, Log } from "viem";
import {
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  toEventSelector,
  toHex,
} from "viem";
import type Cow from "..";
import type { CowOrder } from "./api";
import {
  COW_NATIVE_BUY,
  COW_NETWORKS,
  COW_SETTLEMENT,
  COW_VAULT_RELAYER,
  cowOrderUid,
  ETH_FLOW,
} from "./api";
import type { TokenMeta } from "./watch";

/**
 * Inside sim:fork nothing reaches the orderbook: a CoWSwap order stays open
 * until the script waits for it or says what happens to it, and is then
 * filled by a stand-in solver, through the settlement contract itself. The
 * settlement checks what it checks live (the order's authorisation, the
 * relayer allowance, the owner's balance, validTo), so a script that would
 * leave an order unfillable fails in the simulation.
 */

/** An order as it was placed: what following it or filling it needs. */
export interface PlacedOrder {
  chainId: number;
  uid: Hex;
  /** Who the settlement takes it from: EthFlow for a native sell. */
  owner: Address;
  order: CowOrder;
  /** Until when it can be filled, which EthFlow keeps to itself. */
  validTo: number;
  /** What makes it valid: the signature of an account, the pre-signature
   *  of a contract, or the call to EthFlow. */
  by: "signed" | "presigned" | "ethFlow";
  /** A native sell: who made it, and the order EthFlow knows. */
  ethFlow?: { owner: Address; order: EthFlowOrder };
  tokens?: { sell: TokenMeta; buy: TokenMeta };
}

/** The order was filled or can no longer be: it spends no more of the
 *  allowance it was placed with. */
export const releaseOrder = (
  module: Module,
  {
    chainId,
    uid,
    owner,
    order,
  }: Pick<PlacedOrder, "chainId" | "uid" | "owner" | "order">,
) =>
  releaseAllowance(
    module,
    { chainId, token: order.sellToken, owner, spender: COW_VAULT_RELAYER },
    uid,
  );

const SIM_SOLVER: Address = getAddress(
  keccak256(toHex("evmcrispr.sim.cow-solver")).slice(0, 42),
);
const SOLVER_GAS = parseEther("1");

const abi = parseAbi([
  "function authenticator() view returns (address)",
  "function manager() view returns (address)",
  "function addSolver(address solver)",
  "function balanceOf(address) view returns (uint256)",
  "function setPreSignature(bytes orderUid, bool signed)",
  "function wrapAll()",
  "function invalidateOrder(bytes orderUid)",
  "event Trade(address indexed owner, address sellToken, address buyToken, uint256 sellAmount, uint256 buyAmount, uint256 feeAmount, bytes orderUid)",
  "event PreSignature(address indexed owner, bytes orderUid, bool signed)",
  "function settle(address[] tokens, uint256[] clearingPrices, (uint256 sellTokenIndex, uint256 buyTokenIndex, address receiver, uint256 sellAmount, uint256 buyAmount, uint32 validTo, bytes32 appData, uint256 feeAmount, uint256 flags, uint256 executedAmount, bytes signature)[] trades, (address target, uint256 value, bytes callData)[][3] interactions)",
]);

/** An order as EthFlow takes it. */
export interface EthFlowOrder {
  buyToken: Address;
  receiver: Address;
  sellAmount: bigint;
  buyAmount: bigint;
  appData: Hex;
  feeAmount: bigint;
  validTo: number;
  partiallyFillable: boolean;
  quoteId: bigint;
}

export const ethFlowAbi = parseAbi([
  "struct EthFlowOrder { address buyToken; address receiver; uint256 sellAmount; uint256 buyAmount; bytes32 appData; uint256 feeAmount; uint32 validTo; bool partiallyFillable; int64 quoteId; }",
  "function createOrder(EthFlowOrder order) payable returns (bytes32)",
  "function invalidateOrder(EthFlowOrder order)",
]);

const PRE_SIGNATURE_TOPIC = keccak256(
  toHex("PreSignature(address,bytes,bool)"),
);

const placementAbi = parseAbi([
  "struct Order { address sellToken; address buyToken; address receiver; uint256 sellAmount; uint256 buyAmount; uint32 validTo; bytes32 appData; uint256 feeAmount; bytes32 kind; bool partiallyFillable; bytes32 sellTokenBalance; bytes32 buyTokenBalance; }",
  "struct Signature { uint8 scheme; bytes data; }",
  "event OrderPlacement(address indexed sender, Order order, Signature signature, bytes data)",
]);
const ORDER_PLACEMENT_TOPIC = toEventSelector(placementAbi[0]);

/** The word a contract writes by the hash of its name. */
const wordOf = <T extends string>(hash: Hex, words: readonly T[]) =>
  words.find((word) => keccak256(toHex(word)) === hash) ?? words[0];
const BALANCES = ["erc20", "external", "internal"] as const;

/** GPv2 trade flags: kind, fill-or-kill, balances, and the signing scheme
 *  (pre-sign, or EIP-1271 for an EthFlow order). */
function tradeFlags(order: CowOrder, eip1271: boolean): bigint {
  let flags = (eip1271 ? 2n : 3n) << 5n;
  if (order.kind === "buy") flags |= 1n;
  if (order.partiallyFillable) flags |= 2n;
  if (order.sellTokenBalance === "external") flags |= 2n << 2n;
  if (order.sellTokenBalance === "internal") flags |= 3n << 2n;
  if (order.buyTokenBalance === "internal") flags |= 1n << 4n;
  return flags;
}

/**
 * The solver's side of a fill: its allowlisting and gas, the bought tokens
 * it hands over, and the settlement call. The owner of a signed order first
 * pre-signs it, standing for the EIP-712 signature an account gives live and
 * a fork cannot produce.
 */
export async function simCowFill(
  module: Module,
  { uid, owner, order, by, ethFlow }: PlacedOrder,
  { sold, bought }: { sold: bigint; bought: bigint },
): Promise<Action[]> {
  const client = await module.getClient();
  const authenticator = await client.readContract({
    address: COW_SETTLEMENT,
    abi,
    functionName: "authenticator",
  });
  const manager = await client.readContract({
    address: authenticator,
    abi,
    functionName: "manager",
  });

  const actions: Action[] = [
    addNative(manager, SOLVER_GAS),
    addNative(SIM_SOLVER, SOLVER_GAS),
  ];
  if (by === "signed")
    actions.push({
      from: owner,
      to: COW_SETTLEMENT,
      data: encodeFunctionData({
        abi,
        functionName: "setPreSignature",
        args: [uid, true],
      }),
    });
  actions.push({
    from: manager,
    to: authenticator,
    data: encodeFunctionData({
      abi,
      functionName: "addSolver",
      args: [SIM_SOLVER],
    }),
  });

  if (order.buyToken === COW_NATIVE_BUY) {
    actions.push(addNative(COW_SETTLEMENT, bought));
  } else {
    actions.push(addToken(order.buyToken, COW_SETTLEMENT, bought));
  }

  // Clearing prices at which the order trades exactly these amounts.
  actions.push({
    from: SIM_SOLVER,
    to: COW_SETTLEMENT,
    data: encodeFunctionData({
      abi,
      functionName: "settle",
      args: [
        [order.sellToken, order.buyToken],
        [bought, sold],
        [
          {
            sellTokenIndex: 0n,
            buyTokenIndex: 1n,
            receiver: order.receiver,
            sellAmount: order.sellAmount,
            buyAmount: order.buyAmount,
            validTo: order.validTo,
            appData: order.appData as Hex,
            feeAmount: order.feeAmount,
            flags: tradeFlags(order, !!ethFlow),
            executedAmount: 0n,
            // EIP-1271: the owner's address, then its signature data, which
            // EthFlow does not read.
            signature: owner,
          },
        ],
        // EthFlow holds the native token: a solver wraps it first.
        [
          ethFlow
            ? [
                {
                  target: ETH_FLOW,
                  value: 0n,
                  callData: encodeFunctionData({
                    abi,
                    functionName: "wrapAll",
                  }),
                },
              ]
            : [],
          [],
          [],
        ],
      ],
    }),
  });
  return actions;
}

/** What the settlement traded for the order, by its own event. */
export function tradeOf(
  receipts: unknown[],
  uid: Hex,
): { sold: bigint; bought: bigint } | undefined {
  const logs = receipts.flatMap(
    (receipt) => (receipt as { logs?: Log[] } | undefined)?.logs ?? [],
  );
  const trade = parseEventLogs({ abi, eventName: "Trade", logs }).find(
    ({ address, args }) =>
      isAddressEqual(address, COW_SETTLEMENT) &&
      args.orderUid.toLowerCase() === uid.toLowerCase(),
  );
  return trade && { sold: trade.args.sellAmount, bought: trade.args.buyAmount };
}

/** What takes an order back on-chain. A native sell gets its amount back,
 *  from its owner or, once it expired, from anyone. */
export function cancelActions(
  { uid, owner, ethFlow }: PlacedOrder,
  by: "owner" | "anyone",
): Action[] {
  if (!ethFlow)
    return [
      {
        from: owner,
        to: COW_SETTLEMENT,
        data: encodeFunctionData({
          abi,
          functionName: "invalidateOrder",
          args: [uid],
        }),
      },
    ];
  const from = by === "owner" ? ethFlow.owner : SIM_SOLVER;
  return [
    ...(by === "owner" ? [] : [addNative(from, SOLVER_GAS)]),
    {
      from,
      to: ETH_FLOW,
      data: encodeFunctionData({
        abi: ethFlowAbi,
        functionName: "invalidateOrder",
        args: [ethFlow.order],
      }),
    },
  ];
}

/** The order of this run that a log makes fillable: the one a pre-signature
 *  names, or the one whose terms EthFlow logged. Its sender alone would not
 *  tell two of their orders apart. */
export function placedOrder(
  module: Cow,
  log: { topics: Hex[]; data: Hex },
  chainId: number,
): TaskReference<PlacedOrder> | undefined {
  const topics = log.topics as [Hex, ...Hex[]];
  let uid: Hex;
  if (topics[0]?.toLowerCase() === ORDER_PLACEMENT_TOPIC) {
    const { order } = decodeEventLog({
      abi: placementAbi,
      topics,
      data: log.data,
    }).args;
    uid = cowOrderUid(
      chainId,
      {
        ...order,
        kind: wordOf(order.kind, ["sell", "buy"]),
        sellTokenBalance: wordOf(order.sellTokenBalance, BALANCES),
        buyTokenBalance: wordOf(order.buyTokenBalance, BALANCES),
      },
      ETH_FLOW,
    );
  } else {
    const { orderUid, signed } = decodeEventLog({
      abi,
      eventName: "PreSignature",
      topics,
      data: log.data,
    }).args;
    if (!signed) return undefined;
    uid = orderUid;
  }
  const order = module.placedOrders.get(uid.toLowerCase());
  return order?.chainId === chainId ? order : undefined;
}

/**
 * Sees the orders that a transaction of the fork makes valid: the ones a
 * contract pre-signs, and the native sells. From then on a solver can fill
 * them.
 */
export const cowSolver: Relay = defineRelay({
  id: "cow",
  name: "CoW",
  events: (chainId) =>
    chainId in COW_NETWORKS
      ? [
          { topic: PRE_SIGNATURE_TOPIC, address: COW_SETTLEMENT },
          { topic: ORDER_PLACEMENT_TOPIC, address: ETH_FLOW },
        ]
      : [],
  recognize: async (module: Cow, log, { srcChainId }) => {
    const order = placedOrder(module, log, srcChainId);
    if (order) openTask(order);
    return undefined;
  },
});
