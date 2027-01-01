import "../setup";
import { describe, expect, it } from "bun:test";
import {
  type Address,
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  keccak256,
  maxUint32,
  parseAbi,
  parseAbiParameters,
  toHex,
} from "viem";
import type Cow from "../../src";
import type { CowOrder } from "../../src/order/api";
import { cowOrderUid, ETH_FLOW } from "../../src/order/api";
import { placedOrder, type SimCowOrder } from "../../src/order/sim";

const ME: Address = "0x1111111111111111111111111111111111111111";
const WETH: Address = "0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1";
const GNO: Address = "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb";
const abi = parseAbi([
  "struct Order { address sellToken; address buyToken; address receiver; uint256 sellAmount; uint256 buyAmount; uint32 validTo; bytes32 appData; uint256 feeAmount; bytes32 kind; bool partiallyFillable; bytes32 sellTokenBalance; bytes32 buyTokenBalance; }",
  "struct Signature { uint8 scheme; bytes data; }",
  "event OrderPlacement(address indexed sender, Order order, Signature signature, bytes data)",
]);
const word = (text: string) => keccak256(toHex(text));
const placed = (order: CowOrder) => ({
  address: ETH_FLOW,
  topics: encodeEventTopics({
    abi,
    eventName: "OrderPlacement",
    args: { sender: ME },
  }) as Hex[],
  data: encodeAbiParameters(
    parseAbiParameters(
      "(address,address,address,uint256,uint256,uint32,bytes32,uint256,bytes32,bool,bytes32,bytes32), (uint8,bytes), bytes",
    ),
    [
      [
        order.sellToken,
        order.buyToken,
        order.receiver,
        order.sellAmount,
        order.buyAmount,
        order.validTo,
        order.appData as Hex,
        order.feeAmount,
        word(order.kind),
        order.partiallyFillable,
        word(order.sellTokenBalance),
        word(order.buyTokenBalance),
      ],
      [0, ETH_FLOW],
      "0x",
    ],
  ),
});

describe("the orders a native sell places", () => {
  const order = (buyAmount: bigint): CowOrder => ({
    sellToken: WETH,
    buyToken: GNO,
    receiver: ME,
    sellAmount: 10n,
    buyAmount,
    validTo: Number(maxUint32),
    appData: word("app"),
    feeAmount: 0n,
    kind: "sell",
    partiallyFillable: false,
    sellTokenBalance: "erc20",
    buyTokenBalance: "erc20",
  });
  const known = [order(1n), order(2n)].map(
    (o): SimCowOrder => ({
      chainId: 100,
      uid: cowOrderUid(100, o, ETH_FLOW),
      owner: ETH_FLOW,
      order: o,
      ethFlow: { owner: ME },
    }),
  );
  const module = {
    simCowOrders: new Map(known.map((o) => [o.uid.toLowerCase(), o])),
  } as unknown as Cow;

  it("are told apart by their terms, not by who sent them", () => {
    expect(placedOrder(module, placed(order(2n)), 100)).toBe(known[1]);
    expect(placedOrder(module, placed(order(1n)), 100)).toBe(known[0]);
  });

  it("are none of this run's when their terms are not", () => {
    expect(placedOrder(module, placed(order(3n)), 100)).toBeUndefined();
    expect(placedOrder(module, placed(order(1n)), 1)).toBeUndefined();
  });
});
