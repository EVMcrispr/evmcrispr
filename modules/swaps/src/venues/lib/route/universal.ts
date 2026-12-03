import { ErrorException, encodeAction } from "@evmcrispr/sdk";
import {
  amountParam,
  isRuntimeValue,
  type RuntimeValue,
  smartAbiParameters,
  smartDataAction,
  smartFunctionData,
  smartOperation,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import { encodePacked, parseAbi, parseAbiParameters, zeroAddress } from "viem";
import type Swaps from "../../..";
import { PERMIT2 } from "../../../addresses";
import type { SwapPlan, SwapRequest } from "../../types";
import type { FoundRoute, Hop } from "./search";

/**
 * A searched route as one Universal Router execute(): each run of pools of
 * one protocol is a command (V2_SWAP_EXACT_IN, V3_SWAP_EXACT_IN, V4_SWAP),
 * the router holding what a run delivers until the next run spends its
 * whole balance, and wrapping or unwrapping the native currency where two
 * runs trade it in different forms. Only the last run is bound by the
 * swap's minimum; it pays the recipient.
 */

// UniversalRouter commands.
const V3_SWAP_EXACT_IN = 0x00;
const PERMIT2_TRANSFER_FROM = 0x02;
const SWEEP = 0x04;
const V2_SWAP_EXACT_IN = 0x08;
const WRAP_ETH = 0x0b;
const UNWRAP_WETH = 0x0c;
const V4_SWAP = 0x10;

// v4-periphery actions.
const SWAP_EXACT_IN = 0x07;
const SWAP_EXACT_OUT = 0x09;
const SETTLE = 0x0b;
const SETTLE_ALL = 0x0c;
const TAKE = 0x0e;

// ActionConstants.
const MSG_SENDER: Address = "0x0000000000000000000000000000000000000001";
const ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";
const CONTRACT_BALANCE = 1n << 255n;
const OPEN_DELTA = 0n;

const MAX_UINT48 = (1n << 48n) - 1n;

const routerAbi = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
]);

const PATH_KEYS =
  "(address intermediateCurrency, uint24 fee, int24 tickSpacing, address hooks, bytes hookData)[]";
const exactInParams = parseAbiParameters(
  `(address currencyIn, ${PATH_KEYS} path, uint128 amountIn, uint128 amountOutMinimum)`,
);
const exactOutParams = parseAbiParameters(
  `(address currencyOut, ${PATH_KEYS} path, uint128 amountOut, uint128 amountInMaximum)`,
);

type Input = Hex | RuntimeValue;

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

/** Consecutive pools of one protocol trading the same currency between
 *  them: one command. */
function runs(hops: Hop[]): Hop[][] {
  const out: Hop[][] = [];
  for (const hop of hops) {
    const last = out.at(-1);
    const prev = last?.at(-1);
    if (
      last &&
      prev &&
      prev.protocol === hop.protocol &&
      same(prev.tokenOut, hop.tokenIn)
    )
      last.push(hop);
    else out.push([hop]);
  }
  return out;
}

function v3Path(hops: Hop[]): Hex {
  const types: ("address" | "uint24")[] = ["address"];
  const values: (Address | number)[] = [hops[0].tokenIn];
  for (const hop of hops) {
    types.push("uint24", "address");
    values.push(hop.fee, hop.tokenOut);
  }
  return encodePacked(types, values);
}

const pathKey = (currency: Address, hop: Hop) => ({
  intermediateCurrency: currency,
  fee: hop.fee,
  tickSpacing: hop.tickSpacing,
  hooks: zeroAddress,
  hookData: "0x" as Hex,
});

function v4Actions(
  module: Swaps | undefined,
  actions: number[],
  params: Input[],
): Input {
  return smartAbiParameters(
    module,
    parseAbiParameters("bytes actions, bytes[] params"),
    [
      encodePacked(
        actions.map(() => "uint8" as const),
        actions,
      ),
      params,
    ],
  );
}

/** Gas the router adds to a route's swaps: the call, the Permit2 pull, and
 *  the hand-over between runs. */
export function universalOverheadGas(route: FoundRoute): bigint {
  return 60_000n + 20_000n * BigInt(runs(route.hops).length - 1);
}

export function buildUniversalSwap(
  universalRouter: Address,
  route: FoundRoute,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  return req.kind === "exactIn"
    ? exactIn(universalRouter, route, req, module)
    : exactOut(universalRouter, route, req, module);
}

function exactIn(
  universalRouter: Address,
  route: FoundRoute,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  if (isRuntimeValue(req.amount))
    throw new ErrorException(
      "a searched Uniswap route needs an amount known when the script is built",
    );
  const nativeIn = req.tokenIn === zeroAddress;
  const commands: number[] = [];
  const inputs: Input[] = [];
  const push = (command: number, types: string, values: unknown[]) => {
    commands.push(command);
    inputs.push(smartAbiParameters(module, parseAbiParameters(types), values));
  };

  const parts = runs(route.hops);
  // What the router holds between runs, and in which form.
  let held: Address | undefined;
  parts.forEach((part, i) => {
    const first = part[0];
    const last = part.at(-1)!;
    const isLast = i === parts.length - 1;

    // Where the run's input comes from.
    let payerIsUser = false;
    if (i === 0) {
      if (!nativeIn && same(first.tokenIn, req.tokenIn)) payerIsUser = true;
      else if (nativeIn) held = zeroAddress;
      else {
        // The user's token in another form: pull it in first.
        push(PERMIT2_TRANSFER_FROM, "address, address, uint160", [
          req.tokenIn,
          ADDRESS_THIS,
          req.amount,
        ]);
        held = req.tokenIn;
      }
    }
    if (!payerIsUser && held !== undefined && !same(held, first.tokenIn)) {
      if (first.tokenIn === zeroAddress)
        push(UNWRAP_WETH, "address, uint256", [ADDRESS_THIS, 0n]);
      else push(WRAP_ETH, "address, uint256", [ADDRESS_THIS, CONTRACT_BALANCE]);
    }
    const amountIn = payerIsUser ? req.amount : CONTRACT_BALANCE;

    // Where the run's output goes: the recipient when it is in the form
    // they asked for, else the router, which converts it for them.
    const direct = isLast && same(last.tokenOut, req.tokenOut);
    const recipient = direct ? req.recipient : ADDRESS_THIS;
    const min = isLast ? req.limit : 0n;

    if (first.protocol === "v2") {
      push(V2_SWAP_EXACT_IN, "address, uint256, uint256, address[], bool", [
        recipient,
        amountIn,
        min,
        [first.tokenIn, ...part.map((h) => h.tokenOut)],
        payerIsUser,
      ]);
    } else if (first.protocol === "v3") {
      push(V3_SWAP_EXACT_IN, "address, uint256, uint256, bytes, bool", [
        recipient,
        amountIn,
        min,
        v3Path(part),
        payerIsUser,
      ]);
    } else {
      const swap = smartAbiParameters(module, exactInParams, [
        {
          currencyIn: first.tokenIn,
          path: part.map((h) => pathKey(h.tokenOut, h)),
          amountIn: payerIsUser ? req.amount : OPEN_DELTA,
          amountOutMinimum: min,
        },
      ]);
      const take = smartAbiParameters(
        module,
        parseAbiParameters("address, address, uint256"),
        [last.tokenOut, recipient, OPEN_DELTA],
      );
      commands.push(V4_SWAP);
      inputs.push(
        payerIsUser
          ? v4Actions(
              module,
              [SWAP_EXACT_IN, SETTLE_ALL, TAKE],
              [swap, encodeAbiPair(module, first.tokenIn, req.amount), take],
            )
          : v4Actions(
              module,
              [SETTLE, SWAP_EXACT_IN, TAKE],
              [
                smartAbiParameters(
                  module,
                  parseAbiParameters("address, uint256, bool"),
                  [first.tokenIn, CONTRACT_BALANCE, false],
                ),
                swap,
                take,
              ],
            ),
      );
    }
    held = last.tokenOut;

    if (isLast && !direct) {
      if (req.tokenOut === zeroAddress)
        push(UNWRAP_WETH, "address, uint256", [req.recipient, req.limit]);
      else
        push(WRAP_ETH, "address, uint256", [req.recipient, CONTRACT_BALANCE]);
    }
  });

  return finish(universalRouter, commands, inputs, req, module, {
    value: nativeIn ? req.amount : undefined,
    pulled: nativeIn ? undefined : req.amount,
  });
}

/** Exact output runs on one protocol only (the app's router does not mix
 *  them either): V4 here, V2 and V3 through their own routers. */
function exactOut(
  universalRouter: Address,
  route: FoundRoute,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  const parts = runs(route.hops);
  if (parts.length !== 1 || parts[0][0].protocol !== "v4")
    throw new ErrorException(
      "an exact-output Uniswap route runs on one protocol at a time",
    );
  const hops = parts[0];
  const nativeIn = req.tokenIn === zeroAddress;
  const swap = smartAbiParameters(module, exactOutParams, [
    {
      currencyOut: hops.at(-1)!.tokenOut,
      path: hops.map((h) => pathKey(h.tokenIn, h)),
      amountOut: req.amount,
      amountInMaximum: req.limit,
    },
  ]);
  const commands = [V4_SWAP];
  const inputs: Input[] = [
    v4Actions(
      module,
      [SWAP_EXACT_OUT, SETTLE_ALL, TAKE],
      [
        swap,
        encodeAbiPair(module, hops[0].tokenIn, req.limit),
        smartAbiParameters(
          module,
          parseAbiParameters("address, address, uint256"),
          [hops.at(-1)!.tokenOut, req.recipient, OPEN_DELTA],
        ),
      ],
    ),
  ];
  if (nativeIn) {
    // Return the unspent native currency.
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
  return finish(universalRouter, commands, inputs, req, module, {
    value: nativeIn ? req.limit : undefined,
    pulled: nativeIn ? undefined : req.limit,
  });
}

function encodeAbiPair(
  module: Swaps | undefined,
  currency: Address,
  amount: SwapRequest["limit"],
): Input {
  return smartAbiParameters(
    module,
    parseAbiParameters("address currency, uint256 maxAmount"),
    [currency, amount],
  );
}

function finish(
  universalRouter: Address,
  commands: number[],
  inputs: Input[],
  req: SwapRequest,
  module: Swaps | undefined,
  {
    value,
    pulled,
  }: { value?: SwapRequest["limit"]; pulled?: SwapRequest["limit"] },
): SwapPlan {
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
  const plan: SwapPlan = {
    actions: [smartDataAction(universalRouter, data, value)],
  };
  if (pulled !== undefined && !req.skipApproval && module)
    withPermit2Approval(module, plan, req, universalRouter, pulled);
  return plan;
}

/**
 * The Universal Router pulls tokens through Permit2: the swap command's
 * approval funds the token's allowance to Permit2, and an action before
 * the swap lets Permit2 pass it on to the router until the swap's deadline.
 */
export function withPermit2Approval(
  module: Swaps,
  plan: SwapPlan,
  req: SwapRequest,
  spender: Address,
  amount: SwapRequest["limit"],
): SwapPlan {
  const expiration = smartOperation(module, "min", req.deadline, MAX_UINT48);
  plan.approvalTarget = PERMIT2;
  plan.approvalAmount = amount;
  plan.actions.unshift(
    encodeAction(PERMIT2, "approve(address,address,uint160,uint48)", [
      req.tokenIn,
      spender,
      amountParam(amount),
      amountParam(expiration),
    ]),
  );
  return plan;
}
