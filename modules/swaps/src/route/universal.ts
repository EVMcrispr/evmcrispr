import { described, ErrorException, encodeAction } from "@evmcrispr/sdk";
import {
  isRuntimeValue,
  type Live,
  smartAbiParameters,
  smartDataAction,
  smartFunctionData,
  smartOperation,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import { encodePacked, parseAbi, parseAbiParameters, zeroAddress } from "viem";
import type Swaps from "..";
import { PERMIT2 } from "../addresses";
import type { SwapPlan, SwapRequest } from "../types";
import {
  type FoundRoute,
  type Hop,
  pathAmounts,
  type SwapRoute,
} from "./search";

/**
 * A route as one Universal Router execute(): each run of pools of one
 * protocol is a command (V2_SWAP_EXACT_IN, V3_SWAP_EXACT_IN, V4_SWAP), the
 * router holding what a run delivers until the next run spends its whole
 * balance, and wrapping or unwrapping the native currency where two runs
 * trade it in different forms. On one path, only the last run is bound by
 * the swap's minimum; it pays the recipient. A split route pulls the whole
 * input first, runs each path on its share, and pays the recipient what
 * the paths delivered together, bound by the minimum.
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

type Input = Hex | Live;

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
  hooks: hop.hooks ?? zeroAddress,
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
  route: SwapRoute,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  if (req.kind === "exactOut") {
    if (route.paths.length !== 1)
      throw new ErrorException(
        "an exact-output swap takes one path; a split route sells an exact input",
      );
    return exactOut(universalRouter, route.paths[0], req, module);
  }
  return route.paths.length === 1
    ? exactIn(universalRouter, route.paths[0].hops, req, module)
    : splitExactIn(universalRouter, route, req, module);
}

interface Commands {
  commands: number[];
  inputs: Input[];
  push(command: number, types: string, values: unknown[]): void;
}

function commandList(module: Swaps | undefined): Commands {
  const commands: number[] = [];
  const inputs: Input[] = [];
  return {
    commands,
    inputs,
    push(command, types, values) {
      commands.push(command);
      inputs.push(
        smartAbiParameters(module, parseAbiParameters(types), values),
      );
    },
  };
}

/** One run's swap command. It spends `amountIn`: the user's tokens when
 *  `payerIsUser`, else the router's (an exact amount, or CONTRACT_BALANCE
 *  for all of them). */
function runCommand(
  module: Swaps | undefined,
  out: Commands,
  part: Hop[],
  {
    payerIsUser,
    amountIn,
    recipient,
    min,
  }: {
    payerIsUser: boolean;
    amountIn: SwapRequest["amount"];
    recipient: SwapRequest["recipient"];
    min: SwapRequest["limit"];
  },
) {
  const first = part[0];
  const last = part.at(-1)!;
  if (first.protocol === "v2") {
    out.push(V2_SWAP_EXACT_IN, "address, uint256, uint256, address[], bool", [
      recipient,
      amountIn,
      min,
      [first.tokenIn, ...part.map((h) => h.tokenOut)],
      payerIsUser,
    ]);
    return;
  }
  if (first.protocol === "v3") {
    out.push(V3_SWAP_EXACT_IN, "address, uint256, uint256, bytes, bool", [
      recipient,
      amountIn,
      min,
      v3Path(part),
      payerIsUser,
    ]);
    return;
  }
  const swap = smartAbiParameters(module, exactInParams, [
    {
      currencyIn: first.tokenIn,
      path: part.map((h) => pathKey(h.tokenOut, h)),
      amountIn: payerIsUser ? amountIn : OPEN_DELTA,
      amountOutMinimum: min,
    },
  ]);
  const take = smartAbiParameters(
    module,
    parseAbiParameters("address, address, uint256"),
    [last.tokenOut, recipient, OPEN_DELTA],
  );
  out.commands.push(V4_SWAP);
  out.inputs.push(
    payerIsUser
      ? v4Actions(
          module,
          [SWAP_EXACT_IN, SETTLE_ALL, TAKE],
          [swap, encodeAbiPair(module, first.tokenIn, amountIn), take],
        )
      : v4Actions(
          module,
          [SETTLE, SWAP_EXACT_IN, TAKE],
          [
            smartAbiParameters(
              module,
              parseAbiParameters("address, uint256, bool"),
              [first.tokenIn, amountIn, false],
            ),
            swap,
            take,
          ],
        ),
  );
}

/** Puts what the router holds in `form`: unwraps all its wrapped native
 *  currency, or wraps `amount` of its native currency. */
function convert(
  out: Commands,
  form: Address,
  amount: SwapRequest["amount"] = CONTRACT_BALANCE,
) {
  if (form === zeroAddress)
    out.push(UNWRAP_WETH, "address, uint256", [ADDRESS_THIS, 0n]);
  else out.push(WRAP_ETH, "address, uint256", [ADDRESS_THIS, amount]);
}

function exactIn(
  universalRouter: Address,
  hops: Hop[],
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  const nativeIn = req.tokenIn === zeroAddress;
  const out = commandList(module);
  const parts = runs(hops);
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
        out.push(PERMIT2_TRANSFER_FROM, "address, address, uint160", [
          req.tokenIn,
          ADDRESS_THIS,
          req.amount,
        ]);
        held = req.tokenIn;
      }
    }
    if (!payerIsUser && held !== undefined && !same(held, first.tokenIn))
      convert(out, first.tokenIn);

    // Where the run's output goes: the recipient when it is in the form
    // they asked for, else the router, which converts it for them.
    const direct = isLast && same(last.tokenOut, req.tokenOut);
    runCommand(module, out, part, {
      payerIsUser,
      amountIn: payerIsUser ? req.amount : CONTRACT_BALANCE,
      recipient: direct ? req.recipient : ADDRESS_THIS,
      min: isLast ? req.limit : 0n,
    });
    held = last.tokenOut;

    if (isLast && !direct) {
      if (req.tokenOut === zeroAddress)
        out.push(UNWRAP_WETH, "address, uint256", [req.recipient, req.limit]);
      else
        out.push(WRAP_ETH, "address, uint256", [
          req.recipient,
          CONTRACT_BALANCE,
        ]);
    }
  });

  return finish(universalRouter, out.commands, out.inputs, req, module, {
    value: nativeIn ? req.amount : undefined,
    pulled: nativeIn ? undefined : req.amount,
  });
}

/**
 * A split route: the router takes the whole input, each path spends its
 * share (the last one what is left), every path's output stays in the
 * router, and one sweep pays the recipient all of it, at least the
 * minimum. A step that takes the router's whole balance of a token must
 * not take what it keeps for another path (the rest of the input, the
 * output so far); a route that would is refused.
 */
function splitExactIn(
  universalRouter: Address,
  route: SwapRoute,
  req: SwapRequest,
  module?: Swaps,
): SwapPlan {
  if (isRuntimeValue(req.amount))
    throw new ErrorException(
      "a split route divides its input when the script is built: give an amount known then, or one path",
    );
  const amount = req.amount;
  const nativeIn = req.tokenIn === zeroAddress;
  const amounts = pathAmounts(route, amount);
  const out = commandList(module);
  if (!nativeIn)
    out.push(PERMIT2_TRANSFER_FROM, "address, address, uint160", [
      req.tokenIn,
      ADDRESS_THIS,
      amount,
    ]);

  const key = (a: Address) => a.toLowerCase();
  const outputForms = new Set<string>();
  const refuse = (what: string): never => {
    throw new ErrorException(
      `this split route cannot run in one Universal Router call: ${what}; give its paths as separate swaps`,
    );
  };

  route.paths.forEach((path, k) => {
    const isLastPath = k === route.paths.length - 1;
    const share = isLastPath ? CONTRACT_BALANCE : amounts[k];
    // What the router keeps for later: the rest of the input, the output.
    const kept = new Set(outputForms);
    if (!isLastPath) kept.add(key(req.tokenIn));

    let held: Address = req.tokenIn;
    runs(path.hops).forEach((part, i) => {
      const first = part[0];
      const spent = i === 0 ? share : CONTRACT_BALANCE;
      if (!same(held, first.tokenIn)) {
        // Unwrapping takes all the wrapped currency; wrapping takes an
        // exact share on a path's first run, the whole balance after.
        const takesAll =
          first.tokenIn === zeroAddress || spent === CONTRACT_BALANCE;
        if (takesAll && kept.has(key(held)))
          refuse("converting the native currency would take another path's");
        convert(out, first.tokenIn, spent);
      } else if (spent === CONTRACT_BALANCE && i > 0 && kept.has(key(held)))
        refuse("a path would spend tokens the router keeps for another");
      runCommand(module, out, part, {
        payerIsUser: false,
        amountIn: spent,
        recipient: ADDRESS_THIS,
        min: 0n,
      });
      held = part.at(-1)!.tokenOut;
    });
    outputForms.add(key(held));
  });

  // Pay the recipient, in the form they asked for.
  if (req.tokenOut === zeroAddress) {
    if ([...outputForms].some((f) => f !== zeroAddress))
      out.push(UNWRAP_WETH, "address, uint256", [ADDRESS_THIS, 0n]);
  } else if (outputForms.has(zeroAddress))
    out.push(WRAP_ETH, "address, uint256", [ADDRESS_THIS, CONTRACT_BALANCE]);
  out.push(SWEEP, "address token, address recipient, uint256 amountMin", [
    req.tokenOut,
    req.recipient,
    req.limit,
  ]);

  return finish(universalRouter, out.commands, out.inputs, req, module, {
    value: nativeIn ? amount : undefined,
    pulled: nativeIn ? undefined : amount,
  });
}

/** Exact output runs on one protocol only (the app's router does not mix
 *  them either): V4 here, V2 and V3 through their own routers. */
function exactOut(
  universalRouter: Address,
  route: { hops: Hop[] },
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
  const currencyIn = hops[0].tokenIn;
  const currencyOut = hops.at(-1)!.tokenOut;
  const convertInput = !same(currencyIn, req.tokenIn);
  const convertOutput = !same(currencyOut, req.tokenOut);
  const out = commandList(module);

  // The actual cost is known only after the swap. When the pool takes
  // the other form of the native currency, convert the cap up front,
  // settle the debt from the router and convert the change back.
  if (convertInput) {
    if (!nativeIn)
      out.push(PERMIT2_TRANSFER_FROM, "address, address, uint160", [
        req.tokenIn,
        ADDRESS_THIS,
        req.limit,
      ]);
    convert(out, currencyIn, req.limit);
  }
  const swap = smartAbiParameters(module, exactOutParams, [
    {
      currencyOut,
      path: hops.map((h) => pathKey(h.tokenIn, h)),
      amountOut: req.amount,
      amountInMaximum: req.limit,
    },
  ]);
  out.commands.push(V4_SWAP);
  out.inputs.push(
    v4Actions(
      module,
      [SWAP_EXACT_OUT, convertInput ? SETTLE : SETTLE_ALL, TAKE],
      [
        swap,
        convertInput
          ? smartAbiParameters(
              module,
              parseAbiParameters("address, uint256, bool"),
              [currencyIn, OPEN_DELTA, false],
            )
          : encodeAbiPair(module, currencyIn, req.limit),
        smartAbiParameters(
          module,
          parseAbiParameters("address, address, uint256"),
          [
            currencyOut,
            convertOutput ? ADDRESS_THIS : req.recipient,
            req.amount,
          ],
        ),
      ],
    ),
  );
  if (convertOutput) {
    if (req.tokenOut === zeroAddress)
      out.push(UNWRAP_WETH, "address, uint256", [req.recipient, req.amount]);
    else out.push(WRAP_ETH, "address, uint256", [req.recipient, req.amount]);
  }
  if (convertInput) {
    if (nativeIn) out.push(UNWRAP_WETH, "address, uint256", [MSG_SENDER, 0n]);
    else out.push(WRAP_ETH, "address, uint256", [MSG_SENDER, CONTRACT_BALANCE]);
  } else if (nativeIn) {
    out.push(SWEEP, "address, address, uint256", [zeroAddress, MSG_SENDER, 0n]);
  }
  return finish(universalRouter, out.commands, out.inputs, req, module, {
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
    described(
      encodeAction(PERMIT2, "approve(address,address,uint160,uint48)", [
        req.tokenIn,
        spender,
        amount,
        expiration,
      ]),
      "let Uniswap use the allowance",
      { noun: "permit" },
    ),
  );
  return plan;
}
