import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
  tokenSymbol,
} from "@evmcrispr/sdk";
import {
  ALLOWANCE_LIMITS,
  allowanceCompletions,
  allowanceOption,
  assertSmartComparison,
  buildApprovalActions,
  getSmartCompileContext,
  parseAmount,
} from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { AUTOWRAP_MANAGER, AUTOWRAP_STRATEGY } from "../addresses";
import { requireCore, requirePeripheral } from "../utils/protocol";
import { parseDuration } from "../utils/rate";
import {
  getUnderlyingToken,
  isPureSuperToken,
  resolveSuperToken,
} from "../utils/supertoken";

/** Far-future default expiry (year ~3000), matching Superfluid's own UI. */
const DEFAULT_EXPIRY = 32503680000n;

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "auto-wrap",
  description:
    "Keep a SuperToken balance topped up automatically: when the balance falls below --lower of outflow runway, Superfluid's keepers wrap enough underlying to reach --upper. WARNING: by default this grants the wrap strategy an unlimited allowance on the underlying token (matching Superfluid's own UI, since the schedule is open-ended) — cap it with --allowance.",
  args: [
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
  ],
  opts: [
    {
      name: "lower",
      runtime: true,
      snapshot: true,
      type: "number",
      description:
        "Runway threshold that triggers a wrap, in time units (default 7d; protocol minimum 2d)",
    },
    {
      name: "upper",
      runtime: true,
      snapshot: true,
      type: "number",
      description:
        "Runway to top up to when triggered, in time units (default 14d; protocol minimum 7d)",
    },
    {
      name: "expiry",
      runtime: true,
      snapshot: true,
      type: "number",
      description: "Unix timestamp when the schedule expires (default: never)",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What the strategy may take of the underlying token: an amount, `unlimited` (default, written out in a smart batch), or `keep` to leave it as it is",
    },
  ],
  completions: allowanceCompletions(ALLOWANCE_LIMITS),
  async run(module: Superfluid, { token: tokenArg }, { opts, report }) {
    const token = String(tokenArg);

    const chainId = await requireCore(module);
    const manager = requirePeripheral(AUTOWRAP_MANAGER, chainId, "Auto-Wrap");
    const strategy = requirePeripheral(
      AUTOWRAP_STRATEGY,
      chainId,
      "Auto-Wrap strategy",
    );
    const superToken = await resolveSuperToken(module, token);
    const underlying = await getUnderlyingToken(module, superToken);
    if (isPureSuperToken(underlying)) {
      throw new ErrorException(
        `${superToken} has no underlying token — auto-wrap only works for wrapper SuperTokens`,
      );
    }

    const lower =
      opts.lower === undefined
        ? 604800n
        : parseDuration(opts.lower, "--lower", module);
    const upper =
      opts.upper === undefined
        ? 1209600n
        : parseDuration(opts.upper, "--upper", module);
    await assertSmartComparison(
      module,
      upper,
      ">",
      lower,
      "--upper must be greater than --lower",
    );
    if (opts.allowance === undefined && getSmartCompileContext(module))
      throw new ErrorException(
        "write --allowance in a smart batch: an amount, unlimited or keep",
      );
    const allowance = allowanceOption(opts, module, {
      words: ALLOWANCE_LIMITS,
    });
    const expiry =
      opts.expiry === undefined
        ? DEFAULT_EXPIRY
        : parseAmount(opts.expiry, module, "--expiry");
    const actions: Action[] = [];
    if (allowance !== "keep")
      actions.push(
        ...(await buildApprovalActions(
          module,
          underlying,
          await module.getSender(),
          strategy,
          0n,
          allowance,
        )),
      );
    actions.push(
      encodeAction(
        manager,
        "createWrapSchedule(address,address,address,uint64,uint64,uint64)",
        [superToken, strategy, underlying, expiry, lower, upper],
      ),
    );
    return report
      .task(
        phrase("Auto-wrap into $superToken", {
          superToken: tokenSymbol(superToken),
        }),
      )
      .send("create the schedule", actions, { noun: "schedule" });
  },
});
