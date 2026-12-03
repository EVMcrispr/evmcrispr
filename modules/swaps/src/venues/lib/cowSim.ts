import type { Action, Module } from "@evmcrispr/sdk";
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
import type Swaps from "../..";
import type { CowOrder } from "./cowApi";
import { COW_NATIVE_BUY, COW_NETWORKS, COW_SETTLEMENT } from "./cowApi";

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
}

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
  "event PreSignature(address indexed owner, bytes orderUid, bool signed)",
  "function settle(address[] tokens, uint256[] clearingPrices, (uint256 sellTokenIndex, uint256 buyTokenIndex, address receiver, uint256 sellAmount, uint256 buyAmount, uint32 validTo, bytes32 appData, uint256 feeAmount, uint256 flags, uint256 executedAmount, bytes signature)[] trades, (address target, uint256 value, bytes callData)[][3] interactions)",
]);

const PRE_SIGNATURE_TOPIC = keccak256(
  toHex("PreSignature(address,bytes,bool)"),
);

/** GPv2 trade flags: kind, fill-or-kill, balances, pre-signed. */
function tradeFlags(order: CowOrder): bigint {
  let flags = 3n << 5n; // signing scheme: pre-sign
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
  { uid, owner, order }: SimCowOrder,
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
            flags: tradeFlags(order),
            executedAmount: 0n,
            signature: owner,
          },
        ],
        [[], [], []],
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
export function registerSimCowSolver(module: Swaps): void {
  const sim = module.context.modules.find((m) => m.name === "sim") as
    | (Module & {
        mode?: string | null;
        registerRelayHandler?: (h: unknown) => void;
      })
    | undefined;
  if (!sim?.mode || typeof sim.registerRelayHandler !== "function") return;

  const pending = (log: { topics: Hex[]; data: Hex }, chainId: number) => {
    const { orderUid, signed } = decodePreSignature(log);
    const order = module.simCowOrders.get(orderUid.toLowerCase());
    return signed && order?.chainId === chainId ? order : undefined;
  };

  sim.registerRelayHandler({
    id: "cowswap",
    sourceEvents: (chainId: number) =>
      chainId in COW_NETWORKS
        ? [{ topic: PRE_SIGNATURE_TOPIC, address: COW_SETTLEMENT }]
        : [],
    parse: async (
      log: { topics: Hex[]; data: Hex },
      { srcChainId }: { srcChainId: number },
    ) => (pending(log, srcChainId) ? { dstChainId: srcChainId } : null),
    buildDelivery: async (
      _module: Module,
      log: { topics: Hex[]; data: Hex },
      { dstChainId }: { dstChainId: number },
    ) => {
      const order = pending(log, dstChainId);
      if (!order) return [];
      module.simCowOrders.delete(order.uid.toLowerCase());
      return simCowFill(module, order, { standInSignature: false });
    },
  });
}
