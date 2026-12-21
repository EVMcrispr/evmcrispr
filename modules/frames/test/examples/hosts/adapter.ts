import { silentReport } from "@evmcrispr/sdk/host";
import {
  type LeanSphincsSigner,
  leanSphincsProvider,
  type ProofFrameReceipt,
} from "@evmcrispr/viem-frames";
import { type Address, createPublicClient, type Hex, http } from "viem";
import { createRevmBackend } from "../../../../sim/src/lib/revm-backend";
import {
  type LocalFrameAdapter,
  type LocalFrameConfig,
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
): LocalFrameAdapter {
  const { config, target }: { config: LocalFrameConfig; target: Address } =
    decode(fixture);
  const { provider, verifyLeanSphincs } = leanSphincsProvider({
    ...signer,
    publicKey: config.publicKey,
  });
  const rpc = createPublicClient({
    transport: http(config.rpcUrl),
    cacheTime: 0,
  });
  type Action = Parameters<LocalFrameAdapter["openFork"]>[1];
  let last: Action | undefined;
  const fork = async (action: Action) => {
    const backend = await createRevmBackend({
      chainId: 31337,
      upstreamRpcUrl: config.rpcUrl,
      blockNumber: Number(await rpc.getBlockNumber()),
    });
    return backend.simContext!(action, { report: silentReport });
  };
  return {
    config,
    provider,
    verifyLeanSphincs,
    async openFork(signal, action) {
      signal?.throwIfAborted();
      last = action;
      return fork(action);
    },
    async send(raw, review, signal) {
      if (!last) throw Error("Missing rehearsal");
      const sim = await fork(last);
      const before = await sim.getBalance(target);
      const result = await simulateProofFrameTransaction(review, sim, {
        rawTransaction: raw,
        verifyLeanSphincs,
        signal,
      });
      if (
        result.authorization !== "verified" ||
        (await sim.getBalance(target)) - before !==
          (result.execution === "success" ? 19n : 0n)
      )
        throw Error("Unexpected simulated result");
      const receipt: ProofFrameReceipt = {
        transactionHash: review.txHash,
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
        review.txHash,
        JSON.stringify(receipt, (_, v) =>
          typeof v === "bigint" ? `${v}n` : v,
        ),
      );
      return review.txHash;
    },
    async wait(hash) {
      return decode(await read(hash));
    },
  };
}
