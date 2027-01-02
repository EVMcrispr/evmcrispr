import type { TransactionAction } from "@evmcrispr/sdk";
import {
  defineCommand,
  described,
  ErrorException,
  encodeAction,
  fieldItem,
  Num,
  phrase,
  timeUnits,
  tokenAmountFormatter,
  tokenSymbol,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  approvalsFor,
  parseAmount,
} from "@evmcrispr/sdk/onchain";
import type { Abi, Address } from "viem";
import type Giveth from "..";
import { GIVETH_TIP_SLUG } from "../addresses";
import { tipAmount } from "../utils/amounts";
import { givethLogin } from "../utils/auth";
import type { RecurringDonationRecord } from "../utils/graphql";
import {
  createRecurringDonation,
  fetchProject,
  getAnchor,
  updateRecurringDonation,
  verifyRecurringDonation,
} from "../utils/graphql";
import { saveOnGiveth } from "../utils/record";
import {
  CFA_FORWARDER,
  cfaForwarderAbi,
  donationCurrency,
  getFlowrate,
  INT96_MAX,
  parseFlowRateOrZero,
  resolveDonationSuperToken,
  superTokenAbi,
  toSuperTokenAmount,
} from "../utils/superfluid";
import { sendNow } from "../utils/tx";

const MODES = ["more", "less", "total"] as const;
type Mode = (typeof MODES)[number];

function setFlowrateAction(
  superToken: Address,
  receiver: Address,
  rate: bigint,
): TransactionAction {
  return encodeAction(CFA_FORWARDER, "setFlowrate(address,address,int96)", [
    superToken,
    receiver,
    Num.fromBigInt(rate),
  ]);
}

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "donate-recurring",
  experimental: true,
  description:
    "Start, adjust, or stop a recurring Giveth donation: a Superfluid stream of the token to the anchor contract of the project (Optimism and Base only), recorded in the Giveth database. `total` sets the absolute rate (0 stops the donation), `more`/`less` adjust an existing one by a delta. The token is the underlying (use @token(SYM); the zero address streams the native SuperToken) or a SuperToken address; --wrap converts underlying into the SuperToken first. Signs you in to Giveth (SIWE) and sends the transactions immediately, so it cannot be batched.",
  batchable: false,
  args: [
    {
      name: "rate",
      type: "number",
      explicitZero: true,
      description:
        "Flow rate in wei per second — use a rate literal like 100e18/mo",
    },
    {
      name: "token",
      type: "address",
      description:
        "Token to stream: underlying token, its SuperToken, or the zero address for the native token",
    },
    {
      name: "mode",
      type: "command",
      description:
        "Keyword `total` (set the absolute rate; 0 stops), `more` or `less` (adjust the existing stream by <rate>)",
    },
    { name: "to", type: "keyword" },
    {
      name: "project",
      type: "giveth-project",
      description: "Giveth project URL slug",
    },
  ],
  opts: [
    {
      name: "wrap",
      type: "number",
      description:
        "Amount of underlying token (base units) to wrap into the SuperToken before streaming",
    },
    {
      name: "tip",
      type: "number",
      fractional: true,
      description:
        "Extra stream to Giveth itself as a percentage of <rate> (0-100), added on top (only with `total`)",
    },
    {
      name: "anonymous",
      type: "bool",
      description: "Hide your identity on the recorded donation",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
  ],
  completions: {
    ...allowanceCompletions(),
    mode: () => MODES.map((m) => fieldItem(m)),
  },
  async run(
    module: Giveth,
    { rate, token: { value: token }, mode, project: projectArg },
    { opts, interpreters, report },
  ) {
    const project = String(projectArg);

    if (!MODES.includes(mode as Mode)) {
      throw new ErrorException(
        `expected keyword \`total\`, \`more\` or \`less\`, got "${mode}"`,
      );
    }
    const delta = parseFlowRateOrZero(rate);
    if (mode !== "total" && delta === 0n) {
      throw new ErrorException(`\`${mode} 0\` does not change the stream`);
    }
    if (opts.tip !== undefined && mode !== "total") {
      throw new ErrorException("--tip is only valid with `total`");
    }

    const { actionCallback } = interpreters;
    if (!actionCallback) {
      throw new ErrorException(
        "donate-recurring requires an execution context with wallet access",
      );
    }

    const chainId = await module.getChainId();
    const account = await module.getConnectedAccount(true);
    const boosted = await fetchProject(module, project as string);
    const anchor = getAnchor(boosted, chainId);
    const resolved = await resolveDonationSuperToken(module, token as Address);
    const { superToken } = resolved;

    const prev = await getFlowrate(module, superToken, account, anchor);
    let target: bigint;
    if (mode === "total") {
      target = delta;
    } else if (prev === 0n) {
      throw new ErrorException(
        `there is no recurring donation to ${project} to adjust — use \`total\` to start one`,
      );
    } else {
      target = mode === "more" ? prev + delta : prev - delta;
    }
    if (target < 0n) {
      const fmt = await tokenAmountFormatter(module, superToken);
      throw new ErrorException(
        `the decrease exceeds the current flow rate (${fmt(prev * BigInt(timeUnits.mo))}/mo); use \`total 0\` to stop`,
      );
    }
    if (target > INT96_MAX) {
      throw new ErrorException(
        "the resulting flow rate exceeds the maximum (int96)",
      );
    }
    const stopping = target === 0n;
    if (stopping && prev === 0n) {
      throw new ErrorException(
        `there is no recurring donation to ${project} to stop`,
      );
    }
    if (stopping && (opts.tip !== undefined || opts.wrap !== undefined)) {
      throw new ErrorException(
        "--tip and --wrap are not valid when stopping a recurring donation",
      );
    }

    const tipRate =
      opts.tip === undefined ? 0n : tipAmount(target, Num(opts.tip));
    const anonymous = opts.anonymous === true;

    // Resolve the tip stream before moving funds so a missing tip anchor
    // aborts the whole donation.
    let tipAnchor: Address | undefined;
    let tipProjectId: number | undefined;
    let prevTip = 0n;
    if (tipRate > 0n) {
      const tipProject = await fetchProject(module, GIVETH_TIP_SLUG);
      tipAnchor = getAnchor(tipProject, chainId);
      if (tipAnchor.toLowerCase() === anchor.toLowerCase())
        throw new ErrorException(
          "The donation and its tip use the same stream. Include the tip in the total instead.",
        );
      tipProjectId = tipProject.id;
      prevTip = await getFlowrate(module, superToken, account, tipAnchor);
      if (prevTip + tipRate > INT96_MAX)
        throw new ErrorException(
          "The resulting tip exceeds the maximum flow rate (int96)",
        );
    }

    // Wrap actions, prepared before the buffer check so wrapped funds count.
    const wrapActions: TransactionAction[] = [];
    let wrappedSuperAmount = 0n;
    if (opts.wrap !== undefined) {
      const wrapAmount = parseAmount(opts.wrap);
      if (resolved.native) {
        wrapActions.push(
          encodeAction(superToken, "upgradeByETH()", [], {
            value: wrapAmount,
          }),
        );
        wrappedSuperAmount = wrapAmount;
      } else {
        if (resolved.underlying === superToken) {
          throw new ErrorException(
            `${superToken} has no underlying token to wrap`,
          );
        }
        wrapActions.push(
          ...((await approvalsFor(
            module,
            {
              token: resolved.underlying,
              owner: account,
              spender: superToken,
              amount: wrapAmount,
            },
            opts,
          )) as TransactionAction[]),
        );
        // upgrade() takes the 18-decimal SuperToken amount but pulls the
        // equivalent underlying amount.
        wrappedSuperAmount = await toSuperTokenAmount(
          module,
          resolved.underlying,
          wrapAmount,
        );
        wrapActions.push(
          encodeAction(superToken, "upgrade(uint256)", [
            Num.fromBigInt(wrappedSuperAmount),
          ]),
        );
      }
    }

    // The CFA reverts when the available balance can't cover the extra
    // deposit buffer a higher rate requires (the deposit already held for
    // the current rate is credited) — pre-check to fail with a useful hint.
    if (target > prev || tipRate > 0n) {
      const client = await module.getClient();
      const bufferFor = (rate: bigint) =>
        rate === 0n
          ? Promise.resolve(0n)
          : (client.readContract({
              address: CFA_FORWARDER,
              abi: cfaForwarderAbi as Abi,
              functionName: "getBufferAmountByFlowrate",
              args: [superToken, rate],
            }) as Promise<bigint>);
      const [balance, bufferNew, bufferHeld, tipNew, tipHeld] =
        await Promise.all([
          client.readContract({
            address: superToken,
            abi: superTokenAbi as Abi,
            functionName: "balanceOf",
            args: [account],
          }) as Promise<bigint>,
          bufferFor(target),
          bufferFor(prev),
          bufferFor(prevTip + tipRate),
          bufferFor(prevTip),
        ]);
      // Each stream has its own minimum deposit and rounding. The main
      // stream is updated first, so a decrease frees funds for the tip.
      const needed = bufferNew - bufferHeld + tipNew - tipHeld;
      if (balance + wrappedSuperAmount < needed) {
        const fmt = await tokenAmountFormatter(module, superToken);
        throw new ErrorException(
          `the SuperToken balance (${fmt(balance + wrappedSuperAmount)}) can't cover the stream's deposit buffer (${fmt(needed)}) — wrap more with --wrap`,
        );
      }
    }

    // Inside a simulation the transactions only exist on the fork — skip the
    // sign-in and never report them to Giveth's database.
    const simulation = interpreters.simulation === true;

    // Resolve everything the record needs before asking to move funds.
    const currency = simulation
      ? undefined
      : await donationCurrency(module, resolved);
    const jwt = simulation ? undefined : await givethLogin(module, report);

    const sends = [...wrapActions];
    const wrap = wrapActions.at(-1);
    if (wrap)
      described(wrap, "wrap the funds", {
        noun: "wrap",
        leaves: "The wrapped funds stay",
      });
    sends.push(
      described(
        setFlowrateAction(superToken, anchor, target),
        "set the stream",
        { noun: "stream", leaves: "The stream is set" },
      ),
    );
    // The tip stream is additive: increasing a donation's tip tops up the
    // existing stream to Giveth rather than replacing it.
    const tipAction =
      tipRate > 0n && tipAnchor
        ? described(
            setFlowrateAction(superToken, tipAnchor, prevTip + tipRate),
            "set the stream of the tip",
            { noun: "tip" },
          )
        : undefined;
    const task = report.task(
      phrase("Recurring donation of $token", {
        token: tokenSymbol(superToken),
      }),
    );
    const { txHash, tipTxHash, tipFailure } = await sendNow(
      task,
      sends,
      chainId,
      tipAction,
    );
    if (tipFailure && (!jwt || module.context.signal?.aborted))
      throw tipFailure.error;
    if (!tipFailure) task.done("The stream is set");

    if (jwt === undefined || currency === undefined) {
      report.note(
        "simulation: recurring donation not recorded in Giveth's database",
      );
      return;
    }

    const save = async (
      record: RecurringDonationRecord,
      existing: boolean,
      ended: boolean,
    ) => {
      const id = ended
        ? await updateRecurringDonation(module, jwt, record, "ended")
        : existing
          ? await updateRecurringDonation(module, jwt, record)
          : await createRecurringDonation(module, jwt, record);
      if (!ended) await verifyRecurringDonation(module, jwt, id);
    };

    const records: Parameters<typeof saveOnGiveth>[2] = [
      {
        label: phrase("Recurring donation to $project", {
          project: boosted.slug,
        }),
        save: () =>
          save(
            {
              txHash,
              chainId,
              flowRate: target,
              currency,
              projectId: boosted.id,
              anonymous,
            },
            prev > 0n,
            stopping,
          ),
      },
    ];
    if (tipRate > 0n && tipTxHash && tipProjectId !== undefined) {
      const tip = {
        txHash: tipTxHash,
        chainId,
        flowRate: prevTip + tipRate,
        currency,
        projectId: tipProjectId,
        anonymous,
      };
      records.push({
        label: "Tip to Giveth",
        save: () => save(tip, prevTip > 0n, false),
      });
    }
    const failures = await saveOnGiveth(
      report,
      {
        title: "Save the recurring donation on Giveth",
        kept: "The stream was updated on-chain",
      },
      records,
    );
    if (tipFailure) throw tipFailure.error;
    if (failures.length > 0) {
      throw new ErrorException(
        `the stream was updated on-chain (${txHash}) but recording it in Giveth's database failed: ${failures[0]}`,
      );
    }
  },
});
