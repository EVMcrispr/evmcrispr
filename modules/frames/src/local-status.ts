import {
  decodeAcceptedProofReceipt,
  type ProofFrameOutcome,
  type ProofFrameReview,
  type ProofReceiptContext,
  verifyProofFrameDeployment,
} from "@evmcrispr/viem-frames";
import { type Address, type Hex, isAddress } from "viem";
import {
  type LocalFrameConfig,
  localReads,
  snapshotLocalConfig,
} from "./local-config";
import type { LocalFrameAdapter } from "./local-host";
import { verifierFor } from "./reference-checks";

type Operation = ProofReceiptContext["operations"][number];
export interface LocalFrameContext {
  chainId: 31337;
  genesisHash: Hex;
  txHash: Hex;
  payer: Address;
  operations: (Pick<Operation, "operation" | "target" | "flags"> & {
    executionGas: string;
    stateGas: string;
    valueWei: string;
  })[];
}

export interface LocalFrameStatus {
  context: LocalFrameContext;
  state: "submitting" | "accepted" | "pending" | "dropped" | "included";
  frames?: ProofFrameOutcome[];
}

export function receiptContext(
  config: LocalFrameConfig,
  review: ProofFrameReview,
): LocalFrameContext {
  return {
    chainId: 31337,
    genesisHash: config.deployment.genesisHash,
    txHash: review.txHash,
    payer: review.request.sender,
    operations: review.operations.map(
      ({ operation, target, flags, executionGas, stateGas, valueWei }) => ({
        operation,
        target,
        flags,
        executionGas: String(executionGas),
        stateGas: String(stateGas),
        valueWei: String(valueWei),
      }),
    ),
  };
}

function quantity(value: string, bits: number) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d{0,77})$/.test(value) ||
    BigInt(value) >= 1n << BigInt(bits)
  )
    throw Error("Invalid receipt context");
  return BigInt(value);
}

/** Query one transaction hash. Never create a review, sign or resubmit. */
export async function recoverLocalFrame(
  adapter: Pick<LocalFrameAdapter, "config" | "wait">,
  input: LocalFrameContext,
  signal?: AbortSignal,
): Promise<LocalFrameStatus> {
  try {
    signal?.throwIfAborted();
    const config = snapshotLocalConfig(adapter.config);
    const { chainId, genesisHash, txHash, payer, operations } =
      structuredClone(input);
    const profile = config.profiles.find(
      (p) => p.account.toLowerCase() === payer.toLowerCase(),
    );
    if (
      !profile ||
      chainId !== 31337 ||
      genesisHash !== config.deployment.genesisHash ||
      typeof txHash !== "string" ||
      !/^0x[0-9a-f]{64}$/i.test(txHash) ||
      !Array.isArray(operations) ||
      operations.length < 3
    )
      throw Error();
    const verifier = verifierFor(profile.validators[0]!.scheme);
    const entries = Array.from(
      operations,
      ({ operation, target, flags, executionGas, stateGas, valueWei }, i) => {
        if (
          !isAddress(target) ||
          (i === 0
            ? operation !== "PROOF" || flags !== 0 || target !== verifier
            : i === 1
              ? operation !== "VERIFY" || flags !== 3 || target !== payer
              : !["SENDER", "DEFAULT"].includes(operation) ||
                !(flags === 0 || (flags === 4 && i < operations.length - 1)))
        )
          throw Error();
        return {
          operation,
          target,
          flags,
          executionGas: quantity(executionGas, 64),
          stateGas: quantity(stateGas, 64),
          valueWei: quantity(valueWei, 256),
        };
      },
    );
    const context: LocalFrameContext = {
      chainId,
      genesisHash,
      txHash,
      payer,
      operations: entries.map((e) => ({
        ...e,
        executionGas: String(e.executionGas),
        stateGas: String(e.stateGas),
        valueWei: String(e.valueWei),
      })),
    };
    const { rpc, deployment } = localReads(config);
    await verifyProofFrameDeployment(
      deployment,
      31337n,
      (q) =>
        rpc.request(q.method === "eth_chainId" ? { method: q.method } : q, {
          signal,
          retryCount: 0,
        }),
      verifier,
    );
    signal?.throwIfAborted();
    const receipt = await adapter
      .wait(txHash, signal)
      .catch(() => "pending" as const);
    signal?.throwIfAborted();
    if (receipt === "pending" || receipt === "dropped")
      return { context, state: receipt };
    const { frames } = decodeAcceptedProofReceipt(
      { txHash, payer, operations: entries },
      receipt,
    );
    return { context, state: "included", frames };
  } catch {
    throw Error("Local Frames status unavailable");
  }
}
