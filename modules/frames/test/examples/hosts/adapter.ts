import { silentReport } from "@evmcrispr/sdk/host";
import {
  type Devnet0Review,
  finalizeDevnet0Transaction,
  type LeanSphincsSigner,
  leanSphincsProvider,
  type ProofFrameReceipt,
  type ProofFrameReview,
} from "@evmcrispr/viem-frames";
import { type Address, createPublicClient, type Hex, http } from "viem";
import { createRevmBackend } from "../../../../sim/src/lib/revm-backend";
import {
  type FrameAdapter,
  type FrameConfig,
  fixtureOperations,
  type LocalFrameAdapter,
  simulateDevnet0Transaction,
  simulateProofFrameTransaction,
} from "../../../src";

// Serialize gas quantities and deployment pins losslessly in the test transport.
function decode(text: string) {
  return JSON.parse(text, (_, v) =>
    typeof v === "string" && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v,
  );
}
export function localAdapter(
  fixture: string,
  signer: Pick<LeanSphincsSigner, "sign" | "verify">,
  save: (hash: Hex, receipt: string) => Promise<void>,
  read: (hash: Hex) => Promise<string>,
): FrameAdapter {
  const {
    config,
    target,
    retry,
  }: { config: FrameConfig; target: Address; retry?: boolean } =
    decode(fixture);
  const identity = {
    ...signer,
    publicKey: config.publicKey,
  };
  const rpc = createPublicClient({
    transport: http(config.rpcUrl, {
      fetchOptions: { redirect: "error", credentials: "omit" },
    }),
    cacheTime: 0,
  });
  type Action = Parameters<LocalFrameAdapter["openFork"]>[1];
  let last: Action | undefined;
  const fork = async (action: Action) => {
    const backend = await createRevmBackend({
      chainId: Number(config.deployment.chainId),
      upstreamRpcUrl: config.rpcUrl,
      blockNumber: Number(await rpc.getBlockNumber()),
    });
    return backend.simContext!(action, { report: silentReport });
  };
  let dropped: Hex | undefined;
  const transport = {
    maxRetries: retry ? 1 : 0,
    async openFork(signal: AbortSignal | undefined, action: Action) {
      signal?.throwIfAborted();
      last = action;
      return fork(action);
    },
    async send(
      raw: Hex,
      review: ProofFrameReview | Devnet0Review,
      signal?: AbortSignal,
    ) {
      if (!last) throw Error("Missing rehearsal");
      signal?.throwIfAborted();
      const hash =
        "txHash" in review
          ? review.txHash
          : finalizeDevnet0Transaction(review, raw).txHash;
      // Model a confirmed transport drop before any execution. The original
      // bytes never leave the host and a retry must be byte-for-byte identical.
      if (retry && !dropped) {
        dropped = raw;
        await save(hash, JSON.stringify("dropped"));
        return hash;
      }
      if (dropped && raw !== dropped) throw Error("Retry bytes changed");
      const sim = await fork(last);
      const { sender, nonce } = review.request;
      const balance = await sim.getBalance(sender);
      const before = await sim.getBalance(target);
      const options = {
        rawTransaction: raw,
        verifyLeanSphincs: identity.verify,
        signal,
      };
      const result =
        "txHash" in review
          ? await simulateProofFrameTransaction(review, sim, options)
          : await simulateDevnet0Transaction(review, sim, options);
      const credited = (await sim.getBalance(target)) - before;
      if (
        result.authorization !== "verified" ||
        result.txHash !== hash ||
        result.validation.approve !== 3 ||
        (await sim.getNonce(sender)) !== nonce + 1n ||
        result.fee !== result.gasPrice * result.gasUsed ||
        balance - (await sim.getBalance(sender)) !== result.fee + credited ||
        credited !== (result.execution === "success" ? 19n : 0n)
      )
        throw Error("Unexpected simulated result");
      const receipt: ProofFrameReceipt = {
        transactionHash: hash,
        payer: review.request.sender,
        frames: result.frameReceipts.map((f) => ({
          status: f.status === "success" ? 1 : f.status === "reverted" ? 0 : 2,
          gasUsed: { execution: f.gasUsed, state: f.stateGasUsed },
          logs: f.logs.map(({ address, topics, data }) => ({
            address,
            topics,
            data,
          })),
        })),
      };
      signal?.throwIfAborted();
      await save(
        hash,
        JSON.stringify(
          "txHash" in review
            ? receipt
            : { receipt, operations: fixtureOperations(review) },
          (_, v) => (typeof v === "bigint" ? `${v}n` : v),
        ),
      );
      return hash;
    },
    async wait(hash: Hex) {
      return decode(await read(hash));
    },
  };
  return "format" in config
    ? { ...transport, config, signer: identity }
    : { ...transport, config, ...leanSphincsProvider(identity) };
}
