// What a frame action's review shows, said by the module: every frame as
// written, who pays, and what the wallet will be asked. Host-neutral: plain
// strings and raw calls; the host escapes and decodes them.
import {
  chainLabel,
  type ModuleAction,
  type ModuleActionDescription,
} from "@evmcrispr/sdk";
import { FETCHER_TYPE, PARAM_TYPE } from "@evmcrispr/sdk/onchain";
import { frameSidecarOf } from "@evmcrispr/viem-frames";
import { formatGwei, getAddress } from "viem";
import { FRAME_ACCOUNT_DOMAIN_NAME } from "./account";
import type { FrameModuleAction, ProofActionData } from "./frame-action";
import { frameNetwork, frameNetworkNames } from "./networks";
import { proofReview } from "./proof-account";

type Described = Omit<FrameModuleAction, "description">;

/** Who pays, as the frames say: the first verify frame approving payment. */
function payer({ from, data }: Described): string {
  const paying = data.frames.find(
    (frame) =>
      frame.mode === "verify" &&
      (frame.approve === "payment" || frame.approve === "both"),
  );
  if (!paying) return "no frame (none approves payment)";
  const who = data.account ? "the account" : "the sender";
  return paying.target === null ||
    paying.target.toLowerCase() === from.toLowerCase()
    ? `${who} ${from}`
    : `the sponsor ${paying.target}`;
}

function steps({ from, data }: Described): ModuleActionDescription["steps"] {
  // Verify frames lead; they reserve no state gas.
  let prefix = 0;
  data.frames.forEach((frame, index) => {
    if (frame.mode === "verify") prefix = index + 1;
  });
  const limit = (value: bigint | undefined) =>
    value === undefined ? "none" : String(value);
  return data.frames.map((frame, index) => {
    const scope =
      frame.mode === "verify" ? ` approving ${frame.approve ?? "nothing"}` : "";
    const self =
      frame.target === null
        ? data.account
          ? ", to the account itself"
          : ", to the sender itself"
        : "";
    const atomic = frame.atomic ? ", atomic with the next frame" : "";
    const state = index < prefix ? "0" : limit(frame.stateGas);
    return {
      label: `${frame.mode === "postTx" ? "post-verify" : frame.mode}${scope}${self}${atomic} · gas ${limit(frame.gas)}, state gas ${state}`,
      call: { to: frame.target ?? from, data: frame.data, value: frame.value },
    };
  });
}

/** Why sending will refuse it, said before anything is signed. */
function warning({ chainId, data }: Described): string | undefined {
  const network = frameNetwork(chainId);
  if (!network)
    return `Frame transactions are sent on ${frameNetworkNames()}, not on ${chainLabel(chainId)}: it will be refused.`;
  if (data.mempool === "alt" && !frameSidecarOf(network.chain))
    return `The ${network.chain.name} has no alt mempool: it will be refused (write \`--mempool canonical\`).`;
  return undefined;
}

/** The fees the script gave, which replace the node's when it is sent. */
function feeNote({ data }: Described): string[] {
  const { maxFeePerGas, maxPriorityFeePerGas } = data.fees ?? {};
  const given = [
    maxFeePerGas !== undefined &&
      `max fee per gas ${formatGwei(maxFeePerGas)} gwei`,
    maxPriorityFeePerGas !== undefined &&
      `max priority fee per gas ${formatGwei(maxPriorityFeePerGas)} gwei`,
  ].filter(Boolean);
  return given.length
    ? [`Fees as written, not the node's: ${given.join(", ")}.`]
    : [];
}

export function describeFrameAction(
  action: Described,
): ModuleActionDescription {
  const { from, data, chainId } = action;
  const count = `${data.frames.length} frames`;
  if (!data.account)
    return {
      title: `Frame transaction from ${from}`,
      detail: `${count}, paid by ${payer(action)}`,
      meta: count,
      warning: warning(action),
      steps: steps(action),
      notes: [
        `When it is sent, the wallet of the sender ${from} is asked to sign it as a type 0x06 transaction (eth_signTransaction), with the nonce and fees filled in; a wallet that does not sign frame transactions refuses it.`,
        ...feeNote(action),
      ],
    };
  const owner = data.account.owner;
  const chain = frameNetwork(chainId)?.chain.name ?? chainLabel(chainId);
  return {
    title: `Frame transaction from account ${from}`,
    detail: `${count}, paid by ${payer(action)}`,
    meta: `${count} · typed data signed by ${owner}`,
    warning: warning(action),
    steps: steps(action),
    notes: [
      `When it is sent, the wallet of the owner ${owner} is asked to sign typed data FrameTransaction(bytes32 sigHash).`,
      `Its domain: name "${FRAME_ACCOUNT_DOMAIN_NAME}", version "1", the ${chain}'s chain, verifying contract ${from} (the account).`,
      "sigHash is the transaction's signature hash. The nonce and fees it covers are read from the chain when it is sent, so they and the hash are not shown here: the wallet's prompt shows the hash.",
      ...feeNote(action),
    ],
  };
}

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
  const { operations, txHash, sigHash, profileId } = proofReview(data);
  const labels = proofLabels(data);
  const route =
    s.route === 0 ? "protocol dispatch (0x00)" : "contract dispatch (0x01)";
  return {
    requireReview: true,
    title: `ERC-8286 frame transaction from ${from}`,
    detail: `${s.accountId} · ${route} · chain ${chainId} · signer ${s.signer}`,
    meta: `Fee cap ${fees.maxFeeWei} wei`,
    steps: operations.map((op, i) => {
      const f = data.body[i - 2];
      const label = `${labels[i]} · gas ${op.executionGas}, state gas ${op.stateGas}`;
      if (f)
        return {
          label,
          call: { to: f.target ?? from, data: f.data, value: f.value },
        };
      if (op.operation === "PROOF")
        return { label: `${label} · verifier ${op.target}` };
      return {
        label,
        call: { to: op.target, data: op.data, value: op.valueWei },
      };
    }),
    notes: [
      `${profileId} · ${data.network}`,
      `Account code hash ${s.accountCodeHash} · validator ${s.validator} (${s.encoding}), code hash ${s.validatorCodeHash}, context ${s.context}`,
      `SENDER modes ${s.modes.join(", ")}`,
      `Payer ${from} · nonce ${data.nonce} · total fee cap ${fees.maxFeeWei} wei plus call values · priority cap ${fees.maxPriorityFeePerGasWei} wei/gas`,
      `Transaction hash ${txHash} · ${s.scheme ?? "secp256k1"} signing hash ${sigHash}`,
      "Capabilities checked. The host must successfully rehearse validation before requesting a proof.",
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
