import type { ModuleAction, ModuleActionDescription } from "@evmcrispr/sdk";
import { FETCHER_TYPE, PARAM_TYPE } from "@evmcrispr/sdk/onchain";
import { getAddress } from "viem";
import { fixtureReview } from "./devnet0-fixture";
import type { ProofActionData } from "./frame-action";
import { proofReview } from "./proof-account";

// lowerSmartBatch combines each consecutive run of composable steps into
// one executor call. Transaction steps each keep a separate frame.
function smartFrames({ start, plan }: ProofActionData["plans"][number]) {
  let index = start - 1;
  return plan.steps.map((step, i) => {
    if (step.kind === "transaction" || plan.steps[i - 1]?.kind !== "composable")
      index++;
    return { step, index };
  });
}

export function proofLabels({
  body,
  plans,
  selection,
  lifecycle,
}: ProofActionData) {
  const sources = new Map<number, string[]>();
  for (const { step, index } of plans.flatMap(smartFrames)) {
    const lines = sources.get(index) ?? [];
    if (step.line) lines.push(`line ${step.line}`);
    sources.set(index, lines);
  }
  let first = 0;
  const labels = [
    `Frame 1 · PROOF ${selection.scheme ?? "secp256k1"}`,
    "Frame 2 · VERIFY execution and payment",
  ];
  for (const [i, f] of body.entries()) {
    if (!body[i - 1]?.atomic) first = i;
    const batch =
      f.atomic || first < i
        ? ` · atomic group from frame ${first + 3}${f.atomic ? "" : " (end)"}`
        : "";
    const steps = sources.get(i);
    const smart = steps ? ` · smart batch (${steps.join(", ")})` : "";
    const change = lifecycle
      ? ` · ${lifecycle.kind} ${lifecycle.scheme} validator ${lifecycle.validator} · ${lifecycle.kind === "install" ? "new" : "removed"} signer ${lifecycle.signer}`
      : "";
    labels.push(
      `Frame ${i + 3} · ${f.mode.toUpperCase()}${smart}${batch}${change} · line ${f.line}`,
    );
  }
  return labels;
}

/** Show the executor's actual input segments. Never present runtime bytes as literals. */
function smartSteps({ plans }: ProofActionData) {
  return plans.flatMap(({ start, plan }) => {
    const steps = smartFrames({ start, plan }).map(({ step, index }, i) => {
      const label = `Frame ${index + 3}, smart step ${i + 1}, line ${step.line}`;
      if (step.kind === "transaction") {
        const { to, data, value } = step.action;
        return `${label} · ${to} · ${value ?? 0n} wei · ${data ?? "0x"}`;
      }
      const { inputParams, functionSig } = step.execution;
      const fixed = (type: number) => {
        const p = inputParams.find((p) => p.paramType === type);
        return p?.fetcherType === FETCHER_TYPE.RawBytes
          ? p.paramData
          : undefined;
      };
      const to = fixed(PARAM_TYPE.Target),
        amount = fixed(PARAM_TYPE.Value);
      return [
        label,
        to ? getAddress(`0x${to.slice(-40)}`) : "runtime target",
        amount ? `${BigInt(amount)} wei` : "runtime value",
        functionSig,
        ...inputParams
          .filter((p) => p.paramType === PARAM_TYPE.CallData)
          .map((p) =>
            p.fetcherType === FETCHER_TYPE.RawBytes
              ? `fixed bytes ${p.paramData}`
              : "runtime arguments",
          ),
        step.condition ? "runtime condition" : undefined,
      ]
        .filter(Boolean)
        .join(" · ");
    });
    return [
      `Frame ${start + 3} · executor ${plan.executor} · dependencies ${plan.dependencies.join(", ") || "none"}`,
      ...steps,
    ];
  });
}

export function describeProofAction({
  data,
  from,
  chainId,
}: Omit<
  ModuleAction<ProofActionData>,
  "description"
>): ModuleActionDescription {
  const { selection: s, fees } = data;
  const fixture = data.format === "devnet0-local";
  const review = fixture ? fixtureReview(data) : proofReview(data);
  const { request, sigHash, profileId } = review;
  const labels = proofLabels(data);
  const route =
    s.route === 0 ? "protocol dispatch (0x00)" : "contract dispatch (0x01)";
  return {
    requireReview: true,
    title: fixture
      ? `Simulated Devnet 0 ERC-8286 frame transaction from ${from}`
      : `ERC-8286 frame transaction from ${from}`,
    detail: `${s.accountId} · ${route} · chain ${chainId} · signer ${s.signer}`,
    meta: `Fee cap ${fees.maxFeeWei} wei`,
    steps: request.frames.map((op, i) => {
      const f = data.body[i - 2];
      const label = `${labels[i]} · gas ${op.limits.execution}, state gas ${op.limits.state}`;
      if (f)
        return {
          label,
          call: { to: f.target ?? from, data: f.data, value: f.value },
        };
      if (op.mode === 3) return { label: `${label} · verifier ${op.target}` };
      return {
        label,
        call: {
          to: op.target ?? request.sender,
          data: op.data,
          value: op.valueWei,
        },
      };
    }),
    notes: [
      `${profileId} · ${data.network}`,
      `Account code hash ${s.accountCodeHash} · validator ${s.validator} (${s.encoding}), code hash ${s.validatorCodeHash}, context ${s.context}`,
      `SENDER modes ${s.modes.join(", ")}`,
      `Payer ${from} · nonce ${data.nonce} · total fee cap ${fees.maxFeeWei} wei plus call values · priority cap ${fees.maxPriorityFeePerGasWei} wei/gas`,
      "txHash" in review
        ? `Transaction hash ${review.txHash} · ${s.scheme ?? "secp256k1"} signing hash ${sigHash}`
        : `Devnet 0 leanSPHINCS signing hash ${sigHash} · Transaction ID available after proof finalization`,
      fixture
        ? "The unsigned preview impersonates the account and skips PROOF and VERIFY. After signing, the host checks the proof and runs VERIFY before local submission."
        : "Capabilities checked. The host must successfully rehearse validation before requesting a proof.",
      ...(s.route === 1
        ? [
            "Each SENDER call shown is the inner call of a separate ERC-7579 execute on the account.",
          ]
        : []),
      ...(data.lifecycle
        ? [
            data.lifecycle.scheme !== "secp256k1"
              ? "The secp256k1 validator retains ECDSA authority."
              : data.lifecycle.kind === "install"
                ? "This installation adds ECDSA authority if it succeeds."
                : "Removing this validator does not rule out other ECDSA authority.",
            "Check other validators, executors, recovery, upgrades and ERC-1271 separately. Protocol key status remains unverified.",
          ]
        : []),
      ...smartSteps(data),
    ],
  };
}
