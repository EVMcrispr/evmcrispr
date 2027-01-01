import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
  tokenSymbol,
  unwrap,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  allowanceOption,
  assertSmartComparison,
  buildApprovalActions,
  isRuntimeValue,
  parseAmount,
  releaseAllowance,
  reserveAllowance,
  snapshotSmartAmount,
} from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { FLOW_SCHEDULER } from "../addresses";
import {
  buildOperatorGrantActions,
  PERM_CREATE,
  PERM_DELETE,
} from "../utils/acl";
import { requireCore, requirePeripheral } from "../utils/protocol";
import {
  parseDuration,
  parseFlowRate,
  parseFlowRateOrZero,
} from "../utils/rate";
import { resolveSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "schedule-flow",
  primaryCall: -1,
  description:
    "Schedule a stream to start and/or end at future timestamps, executed by Superfluid's keeper network. Automatically grants the FlowScheduler the flow-operator permissions it needs (create for --start, delete for --end) plus a SuperToken allowance when --start-amount is set. At least one of --start / --end is required; execution is permissionless but not guaranteed if the grants are revoked.",
  args: [
    {
      name: "rate",
      type: "number",
      explicitZero: true,
      snapshot: true,
      runtime: true,
      description:
        "Flow rate in wei per second (e.g. 1000e18/mo); may be 0 for end-only schedules",
    },
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
    { name: "to", type: "keyword" },
    {
      name: "receiver",
      type: "address",
      runtime: true,
      snapshot: true,
      description: "Stream receiver",
    },
  ],
  opts: [
    {
      name: "start",
      type: "number",
      runtime: true,
      description: "Unix timestamp at which the keeper opens the stream",
    },
    {
      name: "start-window",
      runtime: true,
      snapshot: true,
      type: "number",
      description:
        "How long after --start the keeper may still open the stream (default 3d)",
    },
    {
      name: "end",
      type: "number",
      runtime: true,
      description: "Unix timestamp at which the keeper closes the stream",
    },
    {
      name: "start-amount",
      type: "number",
      runtime: true,
      description:
        "Optional lump-sum SuperToken transfer when the stream starts (needs an allowance, granted automatically)",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with what the scheduler is allowed: `increase` (default) adds the tokens and the flow rate it needs, `exact` makes it just that, `keep` leaves it and its permissions as they are. An amount or `unlimited` is of the tokens, and the rate is added",
    },
  ],
  completions: allowanceCompletions(),
  async run(
    module: Superfluid,
    { rate, token: tokenArg, receiver: receiverArg },
    { opts, report },
  ) {
    const token = String(tokenArg);
    const receiver = unwrap(receiverArg);

    const chainId = await requireCore(module);
    const scheduler = requirePeripheral(
      FLOW_SCHEDULER,
      chainId,
      "FlowScheduler",
    );
    const superToken = await resolveSuperToken(module, token);

    const start = await snapshotSmartAmount(
      module,
      opts.start === undefined
        ? 0n
        : parseAmount(opts.start, module, "--start"),
    );
    const end = await snapshotSmartAmount(
      module,
      opts.end === undefined ? 0n : parseAmount(opts.end, module, "--end"),
    );
    if (start === 0n && end === 0n) {
      throw new ErrorException(
        "schedule-flow needs at least one of --start or --end",
      );
    }
    if (start !== 0n && end !== 0n)
      await assertSmartComparison(
        module,
        end,
        ">",
        start,
        "--end must be later than --start",
      );
    if (opts["start-window"] !== undefined && start === 0n)
      throw new ErrorException("--start-window requires --start");
    // The scheduler requires a zero delay when there is no start date.
    const startWindow =
      start === 0n
        ? 0n
        : opts["start-window"] === undefined
          ? 259200n // 3d — how late the keeper may still start the stream
          : parseDuration(opts["start-window"], "--start-window", module);
    const startAmount = await snapshotSmartAmount(
      module,
      opts["start-amount"] === undefined
        ? 0n
        : parseAmount(opts["start-amount"], module, "--start-amount"),
    );
    if (opts["start-amount"] !== undefined && start === 0n) {
      throw new ErrorException("--start-amount requires --start");
    }

    const flowRate =
      opts.start !== undefined
        ? parseFlowRate(rate, "<rate>", module)
        : parseFlowRateOrZero(rate, "<rate>", module);

    const account = await module.getSender();
    const actions: Action[] = [];
    // It replaces the one there was, whose start amount nobody takes now.
    if (!isRuntimeValue(superToken) && !isRuntimeValue(receiver))
      await releaseAllowance(
        module,
        { token: superToken, owner: account, spender: scheduler },
        receiver,
      );

    const allowance = allowanceOption(opts, module);
    if (
      opts["start-amount"] === undefined &&
      (typeof allowance !== "string" || allowance === "unlimited")
    )
      throw new ErrorException(
        "--allowance takes an amount or unlimited only with --start-amount",
      );
    if (allowance !== "keep") {
      const permissions =
        (opts.start !== undefined ? PERM_CREATE : 0) |
        (opts.end !== undefined ? PERM_DELETE : 0);
      actions.push(
        ...(await buildOperatorGrantActions(
          module,
          superToken,
          account,
          scheduler,
          permissions,
          start === 0n ? 0n : flowRate,
          allowance === "exact" ? "exact" : "increase",
        )),
      );
      if (opts["start-amount"] !== undefined) {
        actions.push(
          ...(await buildApprovalActions(
            module,
            superToken,
            account,
            scheduler,
            startAmount,
            allowance,
          )),
        );
      }
    }

    actions.push(
      encodeAction(
        scheduler,
        "createFlowSchedule(address,address,uint32,uint32,int96,uint256,uint32,bytes,bytes)",
        [
          superToken,
          receiver,
          start,
          startWindow,
          flowRate,
          startAmount,
          end,
          "0x",
          "0x",
        ],
      ),
    );
    // The scheduler takes the start amount when it opens the stream.
    if (typeof startAmount === "bigint" && startAmount > 0n)
      await reserveAllowance(
        module,
        { token: superToken, owner: account, spender: scheduler },
        `${receiver}`,
        startAmount,
        typeof start === "bigint" && typeof startWindow === "bigint"
          ? start + startWindow
          : undefined,
      );
    return report
      .task(
        phrase("Schedule a stream of $superToken", {
          superToken: tokenSymbol(superToken),
        }),
      )
      .send("create the schedule", actions, { noun: "schedule" });
  },
});
