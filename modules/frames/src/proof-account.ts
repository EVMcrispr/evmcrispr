import type { ModuleAction } from "@evmcrispr/sdk";
import { lowerSmartBatch, verifySmartDeployment } from "@evmcrispr/sdk/onchain";
import {
  ERC7579_SINGLE_MODE,
  ERC7579_SMART_ABI,
  encodeErc7579Execution,
  pinAccountReads,
  verifyErc8286,
} from "@evmcrispr/sdk/onchain/compiler";
import {
  leanSphincs,
  type ProofFrameRequest,
  reviewProofFrameTransaction,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  isAddressEqual,
  padHex,
  parseAbi,
  zeroHash,
} from "viem";
import type {
  FrameAccountReads,
  FrameSpec,
  ProofActionData,
  ProofIntent,
} from "./frame-action";
import { checkLifecycle } from "./lifecycle";
import {
  checkProofDeployment,
  checkReferencePins,
  checkReferenceSelection,
  verifierFor,
} from "./reference-checks";

const prefix = [
  { mode: 3, flags: 0 },
  { mode: 1, flags: 3 },
] as const;

function mode(frame: FrameSpec) {
  if (frame.mode !== "sender" && frame.mode !== "default")
    throw Error("Expected a SENDER or DEFAULT frame in the ERC-8286 body");
  return {
    mode: frame.mode === "sender" ? (2 as const) : (0 as const),
    flags: frame.atomic ? 4 : 0,
  };
}

export function proofReview({
  selection: s,
  body,
  fees,
  verifyGas,
  nonce,
}: ProofActionData) {
  const pq = s.scheme === "leanSPHINCS";
  return reviewProofFrameTransaction({
    chainId: BigInt(s.chainId),
    nonce,
    nonceKeys: [],
    sender: s.account,
    fees,
    blobVersionedHashes: [],
    frames: [
      {
        ...prefix[0],
        target: verifierFor(s.scheme),
        limits: { execution: pq ? leanSphincs.executionGas : 3100n, state: 0n },
        valueWei: 0n,
        key: pq ? s.signer : padHex(s.signer),
        message: zeroHash,
        proofLength: pq ? leanSphincs.signatureBytes : 65,
      },
      ...accountCalls(s, verifyGas, body),
    ],
  });
}

// The VERIFY and dispatch ABI is identical on Devnet 0 and the local draft.
// Proof layout, validator deployment and signing stay revision-specific.
export function accountCalls(
  s: Pick<
    ProofActionData["selection"],
    "account" | "validator" | "validatorData" | "encoding" | "route"
  >,
  verifyGas: bigint,
  body: readonly FrameSpec[],
): ProofFrameRequest["frames"] {
  const data =
    s.encoding === "abi"
      ? encodeAbiParameters(
          [{ type: "address" }, { type: "bytes" }],
          [s.validator, s.validatorData],
        )
      : encodePacked(["address", "bytes"], [s.validator, s.validatorData]);
  return [
    {
      ...prefix[1],
      target: null,
      limits: { execution: verifyGas, state: 0n },
      valueWei: 0n,
      data: encodeFunctionData({
        abi: parseAbi(["function verify(bytes)"]),
        functionName: "verify",
        args: [data],
      }),
    },
    ...body.map((frame) => {
      const to = frame.target ?? s.account;
      const wrapped = frame.mode === "sender" && s.route === 1;
      return {
        ...mode(frame),
        limits: { execution: frame.gas!, state: frame.stateGas! },
        target: wrapped ? s.account : to,
        valueWei: wrapped ? 0n : frame.value,
        data: wrapped
          ? encodeErc7579Execution([
              { to, value: frame.value, data: frame.data },
            ])
          : frame.data,
      };
    }),
  ];
}

export function requireProfile(
  host: FrameAccountReads,
  account: Address,
  chainId: number,
) {
  const profiles = host.profiles.filter(
    (p) => p.chainId === chainId && isAddressEqual(p.account, account),
  );
  if (profiles.length !== 1 || host.deployment.chainId !== BigInt(chainId))
    throw Error(
      "Expected one configured ERC-8286 account profile for this chain",
    );
  checkReferencePins(profiles[0]!);
  return profiles[0]!;
}

export async function checkProofAccount(
  host: FrameAccountReads,
  {
    chainId,
    from: account,
    data,
  }: Pick<ModuleAction<ProofIntent>, "from" | "chainId" | "data">,
  signal?: AbortSignal,
): Promise<ProofActionData> {
  const { rpc, deployment } = host;
  const profile = requireProfile(host, account, chainId);
  const selection = await verifyErc8286(rpc, {
    chainId,
    account,
    profile,
    validator: data.validator,
    frames: [...prefix, ...data.body.map(mode)],
    signal,
  });
  await checkProofDeployment(host, rpc, chainId, selection, signal);
  const client = await checkReferenceSelection(
    rpc,
    selection,
    data.body,
    signal,
  );
  const lifecycle = await checkLifecycle(
    host,
    profile,
    selection,
    client,
    data,
    signal,
  );
  for (const { start, plan } of data.plans) {
    if (
      plan.crossChain ||
      plan.route !== "executor" ||
      !isAddressEqual(plan.account, account) ||
      plan.chainId !== chainId
    )
      throw Error("Unsupported ERC-8286 smart batch context");
    const calls = lowerSmartBatch(plan);
    if (
      !calls.length ||
      data.body[start - 1]?.atomic ||
      calls.some((call, i) => {
        const f = data.body[start + i];
        const linked = i < calls.length - 1;
        return (
          f?.mode !== "sender" ||
          (f.target ?? account) !== call.to ||
          f.data !== (call.data ?? "0x") ||
          f.value !== (call.value ?? 0n) ||
          Boolean(f.atomic) !== linked
        );
      })
    )
      throw Error("Smart batch differs from the frame calls");
    const snapshot = await pinAccountReads(rpc, chainId, signal);
    // The pinned client permits only contract and storage reads. Its chain
    // was verified before taking the snapshot.
    await verifySmartDeployment(
      { ...snapshot.client, getChainId: async () => snapshot.chainId },
      plan,
    );
    const installed = await snapshot.client.readContract({
      address: account,
      abi: ERC7579_SMART_ABI,
      functionName: "isModuleInstalled",
      args: [2n, plan.executor, "0x"],
    });
    if (!installed) throw Error("The smart-batch executor is not installed");
    // Contract dispatch already checks single mode. Protocol dispatch needs
    // it for the executor's executeFromExecutor callbacks.
    if (
      selection.route === 0 &&
      plan.steps.some((step) => step.kind === "composable")
    ) {
      const single = await snapshot.client.readContract({
        address: account,
        abi: ERC7579_SMART_ABI,
        functionName: "supportsExecutionMode",
        args: [ERC7579_SINGLE_MODE],
      });
      if (!single) throw Error("Missing ERC-7579 single revert mode");
    }
  }
  const nonce = await rpc
    .request(
      { method: "eth_getTransactionCount", params: [account, "pending"] },
      { retryCount: 0, signal },
    )
    .catch(() => {
      signal?.throwIfAborted();
      throw Error("Could not read the pending frame account nonce");
    });
  if (
    typeof nonce !== "string" ||
    !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/.test(nonce)
  )
    throw Error("Invalid pending frame account nonce");
  const { genesisHash, fork, fixtureRelease } = deployment;
  return {
    ...data,
    lifecycle,
    body: lifecycle ? [{ ...data.body[0]!, target: account }] : data.body,
    selection,
    nonce: BigInt(nonce),
    network: `${fixtureRelease}, genesis ${genesisHash}, fork ${fork.name} at ${fork.timestamp}`,
  };
}
