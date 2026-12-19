import { encodeAction } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { zeroAddress } from "viem";
import type { SwapPlan, SwapRequest } from "../types";

/** A path through a UniswapV2-style router's pairs. */
export function buildV2Swap(
  router: Address,
  path: Address[],
  req: SwapRequest,
): SwapPlan {
  const nativeIn = req.tokenIn === zeroAddress;
  const nativeOut = req.tokenOut === zeroAddress;
  const pathParam = path as string[];
  const to = req.recipient;
  const deadline = req.deadline;

  if (req.kind === "exactIn") {
    const minOut = req.limit;
    const amountIn = req.amount;
    if (nativeIn) {
      return {
        actions: [
          encodeAction(
            router,
            "swapExactETHForTokens(uint256,address[],address,uint256)",
            [minOut, pathParam, to, deadline],
            { value: req.amount },
          ),
        ],
      };
    }
    const signature = nativeOut
      ? "swapExactTokensForETH(uint256,uint256,address[],address,uint256)"
      : "swapExactTokensForTokens(uint256,uint256,address[],address,uint256)";
    return {
      approvalTarget: router,
      approvalAmount: req.amount,
      actions: [
        encodeAction(router, signature, [
          amountIn,
          minOut,
          pathParam,
          to,
          deadline,
        ]),
      ],
    };
  }

  const amountOut = req.amount;
  const maxIn = req.limit;
  if (nativeIn) {
    return {
      actions: [
        encodeAction(
          router,
          "swapETHForExactTokens(uint256,address[],address,uint256)",
          [amountOut, pathParam, to, deadline],
          { value: req.limit },
        ),
      ],
    };
  }
  const signature = nativeOut
    ? "swapTokensForExactETH(uint256,uint256,address[],address,uint256)"
    : "swapTokensForExactTokens(uint256,uint256,address[],address,uint256)";
  return {
    approvalTarget: router,
    approvalAmount: req.limit,
    actions: [
      encodeAction(router, signature, [
        amountOut,
        maxIn,
        pathParam,
        to,
        deadline,
      ]),
    ],
  };
}
