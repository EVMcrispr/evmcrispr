import type { Action, Module } from "@evmcrispr/sdk";
import { registerRelayHandler } from "@evmcrispr/sdk";
import { releaseAllowance } from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import {
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  parseEther,
  toHex,
} from "viem";
import type Cow from "..";
import type { CowOrder } from "./api";
import {
  COW_NATIVE_BUY,
  COW_NETWORKS,
  COW_SETTLEMENT,
  COW_VAULT_RELAYER,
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

const ORDER_PLACEMENT_TOPIC = keccak256(
  toHex(
    "OrderPlacement(address,(address,address,address,uint256,uint256,uint32,bytes32,uint256,bytes32,bool,bytes32,bytes32),(uint8,bytes),bytes)",
  ),
);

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
    {
      type: "rpc",
      method: "sim_addNativeBalance",
      params: [manager, toHex(SOLVER_GAS)],
    },
    {
      type: "rpc",
      method: "sim_addNativeBalance",
      params: [SIM_SOLVER, toHex(SOLVER_GAS)],
    },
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
    actions.push({
      type: "rpc",
      method: "sim_addNativeBalance",
      params: [COW_SETTLEMENT, toHex(order.buyAmount)],
    });
  } else {
    const held = await client.readContract({
      address: order.buyToken,
      abi,
      functionName: "balanceOf",
      args: [COW_SETTLEMENT],
    });
    actions.push({
      type: "rpc",
      method: "sim_dealToken",
      params: [order.buyToken, COW_SETTLEMENT, toHex(held + order.buyAmount)],
    });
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

function decodePreSignature(log: { topics: Hex[]; data: Hex }) {
  return decodeEventLog({
    abi,
    eventName: "PreSignature",
    topics: log.topics as [Hex, ...Hex[]],
    data: log.data,
  }).args;
}

/**
 * Fill a contract's simulated orders once the fork sees its pre-signature:
 * the sim delivers a same-chain relay right after the transaction. No-op
 * outside simulations.
 */
export function registerSimCowSolver(module: Cow): void {
  /** The orders a log makes fillable: the one a pre-signature names, or
   *  the EthFlow orders its sender created. */
  const pending = (
    log: { topics: Hex[]; data: Hex },
    chainId: number,
  ): SimCowOrder[] => {
    if (log.topics[0]?.toLowerCase() === ORDER_PLACEMENT_TOPIC) {
      const sender = `0x${log.topics[1]?.slice(26)}`.toLowerCase();
      return [...module.simCowOrders.values()].filter(
        (o) =>
          o.chainId === chainId && o.ethFlow?.owner.toLowerCase() === sender,
      );
    }
    const { orderUid, signed } = decodePreSignature(log);
    const order = module.simCowOrders.get(orderUid.toLowerCase());
    return signed && order?.chainId === chainId && !order.ethFlow
      ? [order]
      : [];
  };

  registerRelayHandler(module, {
    id: "cow",
    sourceEvents: (chainId: number) =>
      chainId in COW_NETWORKS
        ? [
            { topic: PRE_SIGNATURE_TOPIC, address: COW_SETTLEMENT },
            { topic: ORDER_PLACEMENT_TOPIC, address: ETH_FLOW },
          ]
        : [],
    parse: async (log, { srcChainId }) =>
      pending(log, srcChainId).length ? { dstChainId: srcChainId } : null,
    buildDelivery: async (_module, log, { dstChainId }) => {
      const actions: Action[] = [];
      for (const order of pending(log, dstChainId)) {
        module.simCowOrders.delete(order.uid.toLowerCase());
        await releaseOrder(module, order);
        actions.push(
          ...(await simCowFill(module, order, { standInSignature: false })),
        );
      }
      return actions;
    },
  });
}
