import {
  isRuntimeValue,
  type RuntimeValue,
  smartAbiParameters,
  smartDataAction,
  smartFunctionData,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { encodePacked, parseAbi, parseAbiParameters, zeroAddress } from "viem";
import type Swaps from "../..";
import type { V4Deployment } from "../../addresses";
import type { SwapPlan, SwapRequest } from "../types";

// V4 addresses native ETH directly as currency address(0): a poolKey's
// currencies are sorted numerically, so ETH is always currency0.

// v4-periphery Actions (the subset the adapter emits).
const SWAP_EXACT_IN_SINGLE = 0x06;
const SWAP_EXACT_OUT_SINGLE = 0x08;
const SETTLE_ALL = 0x0c;
const TAKE = 0x0e;
const TAKE_ALL = 0x0f;

// UniversalRouter commands.
const V4_SWAP = 0x10;
const SWEEP = 0x04;

/** UniversalRouter sentinel for "the caller of execute()". */
const MSG_SENDER: Address = "0x0000000000000000000000000000000000000001";

const routerAbi = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
]);

const exactInputSingleParams = parseAbiParameters(
  "((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountIn, uint128 amountOutMinimum, bytes hookData)",
);
const exactOutputSingleParams = parseAbiParameters(
  "((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 amountOut, uint128 amountInMaximum, bytes hookData)",
);

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

/** A quoted V4 route: the (hookless) pool plus the swap direction. */
export interface V4Route {
  poolKey: PoolKey;
  zeroForOne: boolean;
}

export function toPoolKey(
  a: Address,
  b: Address,
  fee: number,
  tickSpacing: number,
) {
  const [currency0, currency1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  return {
    currency0,
    currency1,
    fee,
    tickSpacing,
    hooks: zeroAddress,
  } satisfies PoolKey;
}

export function buildV4Swap(
  deployment: V4Deployment,
  route: V4Route,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  const nativeIn = req.tokenIn === zeroAddress;
  const exactIn = req.kind === "exactIn";
  const inputAmount = exactIn ? req.amount : req.limit;
  const takeToSender =
    !isRuntimeValue(req.recipient) &&
    req.recipient.toLowerCase() === req.from.toLowerCase();

  const swapParams = exactIn
    ? smartAbiParameters(module, exactInputSingleParams, [
        {
          poolKey: route.poolKey,
          zeroForOne: route.zeroForOne,
          amountIn: req.amount,
          amountOutMinimum: req.limit,
          hookData: "0x",
        },
      ])
    : smartAbiParameters(module, exactOutputSingleParams, [
        {
          poolKey: route.poolKey,
          zeroForOne: route.zeroForOne,
          amountOut: req.amount,
          amountInMaximum: req.limit,
          hookData: "0x",
        },
      ]);
  const settleParams = smartAbiParameters(
    module,
    parseAbiParameters("address currency, uint256 maxAmount"),
    [req.tokenIn, inputAmount],
  );
  // TAKE_ALL re-checks the minimum for the sender; TAKE routes the full
  // open delta (amount 0) to a custom recipient, the swap action itself
  // already enforcing the bound.
  const takeParams = takeToSender
    ? smartAbiParameters(
        module,
        parseAbiParameters("address currency, uint256 minAmount"),
        [req.tokenOut, exactIn ? req.limit : req.amount],
      )
    : smartAbiParameters(
        module,
        parseAbiParameters(
          "address currency, address recipient, uint256 amount",
        ),
        [req.tokenOut, req.recipient, 0n],
      );

  const actions = encodePacked(
    ["uint8", "uint8", "uint8"],
    [
      exactIn ? SWAP_EXACT_IN_SINGLE : SWAP_EXACT_OUT_SINGLE,
      SETTLE_ALL,
      takeToSender ? TAKE_ALL : TAKE,
    ],
  );
  const v4Input = smartAbiParameters(
    module,
    parseAbiParameters("bytes actions, bytes[] params"),
    [actions, [swapParams, settleParams, takeParams]],
  );

  const commands: number[] = [V4_SWAP];
  const inputs: (`0x${string}` | RuntimeValue)[] = [v4Input];
  if (nativeIn && !exactIn) {
    // Return the unspent portion of msg.value.
    commands.push(SWEEP);
    inputs.push(
      smartAbiParameters(
        module,
        parseAbiParameters(
          "address token, address recipient, uint256 amountMin",
        ),
        [zeroAddress, MSG_SENDER, 0n],
      ),
    );
  }

  const data = smartFunctionData(module, {
    abi: routerAbi,
    functionName: "execute",
    args: [
      encodePacked(
        commands.map(() => "uint8" as const),
        commands,
      ),
      inputs,
      req.deadline,
    ],
  });

  return {
    actions: [
      smartDataAction(
        deployment.universalRouter,
        data,
        nativeIn ? inputAmount : undefined,
      ),
    ],
  };
}
