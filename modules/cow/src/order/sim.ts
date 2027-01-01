import type { Action, Module, Relay } from "@evmcrispr/sdk";
import { addNative, addToken, defineRelay } from "@evmcrispr/sdk";
import { releaseAllowance } from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import {
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  parseEther,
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

/**
 * Inside sim:fork nothing reaches the orderbook: a CoWSwap order is filled
 * on the fork by a stand-in solver, through the settlement contract itself,
 * at the order's limit — the worst price the order accepts. The settlement
 * checks what it checks live (the order's authorisation, the relayer
 * allowance, the owner's balance, validTo), so a script that would leave an
 * order unfillable fails in the simulation.
 */

/** An order simulated in this run, waiting for its owner's pre-signature. */
export interface SimCowOrder {
  chainId: number;
  uid: Hex;
  owner: Address;
  order: CowOrder;
  /** An EthFlow order: EthFlow owns it and signs it (EIP-1271); `owner` is
   *  who created it, whose createOrder call makes it fillable. */
  ethFlow?: { owner: Address };
}

/** The order was filled or can no longer be: it spends no more of the
 *  allowance it was placed with. */
export const releaseOrder = (
  module: Module,
  { uid, owner, order }: Pick<SimCowOrder, "uid" | "owner" | "order">,
) =>
  releaseAllowance(
    module,
    { token: order.sellToken, owner, spender: COW_VAULT_RELAYER },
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
  "event PreSignature(address indexed owner, bytes orderUid, bool signed)",
  "function settle(address[] tokens, uint256[] clearingPrices, (uint256 sellTokenIndex, uint256 buyTokenIndex, address receiver, uint256 sellAmount, uint256 buyAmount, uint32 validTo, bytes32 appData, uint256 feeAmount, uint256 flags, uint256 executedAmount, bytes signature)[] trades, (address target, uint256 value, bytes callData)[][3] interactions)",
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
 * it hands over, and the settlement call. With `standInSignature`, the
 * owner first pre-signs the order, standing for the EIP-712 signature an
 * account gives live and a fork cannot produce.
 */
export async function simCowFill(
  module: Module,
  { uid, owner, order, ethFlow }: SimCowOrder,
  { standInSignature }: { standInSignature: boolean },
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
  if (standInSignature)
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
    actions.push(addNative(COW_SETTLEMENT, order.buyAmount));
  } else {
    actions.push(addToken(order.buyToken, COW_SETTLEMENT, order.buyAmount));
  }

  // Clearing prices that execute the order exactly at its limit.
  actions.push({
    from: SIM_SOLVER,
    to: COW_SETTLEMENT,
    data: encodeFunctionData({
      abi,
      functionName: "settle",
      args: [
        [order.sellToken, order.buyToken],
        [order.buyAmount, order.sellAmount],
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

/** The order of this run that a log makes fillable: the one a pre-signature
 *  names, or the one whose terms EthFlow logged. Its sender alone would not
 *  tell two of their orders apart. */
export function placedOrder(
  module: Cow,
  log: { topics: Hex[]; data: Hex },
  chainId: number,
): SimCowOrder | undefined {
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
  const order = module.simCowOrders.get(uid.toLowerCase());
  return order?.chainId === chainId ? order : undefined;
}

/**
 * CoW's solver: fills a contract's simulated orders once the fork sees their
 * pre-signature. A same-chain relay works right after the transaction.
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
  recognize: async (module: Cow, log, { srcChainId }) =>
    placedOrder(module, log, srcChainId)
      ? { dstChainId: srcChainId }
      : undefined,
  deliver: async (module: Cow, log, { dstChainId }) => {
    const order = placedOrder(module, log, dstChainId);
    if (!order) return [];
    module.simCowOrders.delete(order.uid.toLowerCase());
    await releaseOrder(module, order);
    return simCowFill(module, order, { standInSignature: false });
  },
});
