import {
  type RuntimeValue,
  smartDataAction,
  smartFunctionData,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { encodePacked, parseAbi, zeroAddress } from "viem";
import type Swaps from "..";
import type { V3Deployment } from "../addresses";
import type { SwapPlan, SwapRequest } from "../types";

// SwapRouter02 sentinel: recipient meaning "the router itself" (used to
// hold WETH for a trailing unwrapWETH9 call).
const ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";

const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function exactOutput((bytes path, address recipient, uint256 amountOut, uint256 amountInMaximum) params) payable returns (uint256 amountIn)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
  "function refundETH() payable",
]);

/** A quoted V3 route: hop tokens plus the fee tier of each hop. */
export interface V3Route {
  tokens: Address[];
  fees: number[];
}

/** Pack a V3 route as the router expects: token(20) fee(3) token(20)...
 *  exactOutput paths are encoded in reverse (output token first). */
function encodePath(route: V3Route, reverse: boolean): `0x${string}` {
  const tokens = reverse ? [...route.tokens].reverse() : route.tokens;
  const fees = reverse ? [...route.fees].reverse() : route.fees;
  const types: ("address" | "uint24")[] = ["address"];
  const values: (Address | number)[] = [tokens[0]];
  for (let i = 0; i < fees.length; i++) {
    types.push("uint24", "address");
    values.push(fees[i], tokens[i + 1]);
  }
  return encodePacked(types, values);
}

export function buildV3Swap(
  deployment: V3Deployment,
  route: V3Route,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  const nativeIn = req.tokenIn === zeroAddress;
  const nativeOut = req.tokenOut === zeroAddress;
  const swapRecipient = nativeOut ? ADDRESS_THIS : req.recipient;
  const calls: (`0x${string}` | RuntimeValue)[] = [];

  if (req.kind === "exactIn") {
    if (route.fees.length === 1) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: route.tokens[0],
              tokenOut: route.tokens[1],
              fee: route.fees[0],
              recipient: swapRecipient,
              amountIn: req.amount,
              amountOutMinimum: req.limit,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      );
    } else {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactInput",
          args: [
            {
              path: encodePath(route, false),
              recipient: swapRecipient,
              amountIn: req.amount,
              amountOutMinimum: req.limit,
            },
          ],
        }),
      );
    }
    if (nativeOut) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "unwrapWETH9",
          args: [req.limit, req.recipient],
        }),
      );
    }
  } else {
    if (route.fees.length === 1) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactOutputSingle",
          args: [
            {
              tokenIn: route.tokens[0],
              tokenOut: route.tokens[1],
              fee: route.fees[0],
              recipient: swapRecipient,
              amountOut: req.amount,
              amountInMaximum: req.limit,
              sqrtPriceLimitX96: 0n,
            },
          ],
        }),
      );
    } else {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "exactOutput",
          args: [
            {
              path: encodePath(route, true),
              recipient: swapRecipient,
              amountOut: req.amount,
              amountInMaximum: req.limit,
            },
          ],
        }),
      );
    }
    if (nativeOut) {
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "unwrapWETH9",
          args: [req.amount, req.recipient],
        }),
      );
    }
    if (nativeIn) {
      // Return the unspent portion of msg.value.
      calls.push(
        smartFunctionData(module, {
          abi: routerAbi,
          functionName: "refundETH",
        }),
      );
    }
  }

  const data = smartFunctionData(module, {
    abi: routerAbi,
    functionName: "multicall",
    args: [req.deadline, calls],
  });
  const inputAmount = req.kind === "exactIn" ? req.amount : req.limit;

  return {
    ...(nativeIn
      ? {}
      : { approvalTarget: deployment.router, approvalAmount: inputAmount }),
    actions: [
      smartDataAction(
        deployment.router,
        data,
        nativeIn ? inputAmount : undefined,
      ),
    ],
  };
}
