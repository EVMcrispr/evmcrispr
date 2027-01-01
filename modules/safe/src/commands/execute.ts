import {
  defineCommand,
  ErrorException,
  isTransactionAction,
  phrase,
  truncateAddress,
} from "@evmcrispr/sdk";
import type Safe from "..";
import { batchDeployment } from "../addresses";
import {
  acceptSafeInput,
  assertSafeVersion,
  buildSafeTx,
  classifySafeInput,
  encodeExecTransaction,
  fetchQueuedSignable,
  getSafeNonce,
  interpretSafeBlock,
  smartPlanFor,
} from "../utils";
import { ALLOW_OPTS, HASH_OPT } from "../utils/assess";
import { callsCrossChainProxy } from "../utils/crossChain";
import { executorCompletes, gateSignable } from "../utils/gate";
import { pendingOf, pendingRefusal, recordExecution } from "../utils/pending";
import { executableRejection, isCancelKeyword } from "../utils/queue";
import { signableTitle } from "../utils/sign";
import {
  expectHash,
  expectKind,
  type SafeSignable,
  transactionSignable,
} from "../utils/signables";
import { markSimulatedExecuted } from "../utils/simulated";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "The Safe, its nonce and its signatures are read when the script is built, and the execution joins the smart batch as one fixed call. Its own block is an ordinary one: it takes no smart block and no value resolved on-chain.",
  },
  name: "execute",
  description:
    "Execute a Safe transaction on-chain from a command block, cancel (a rejection of the pending transaction), the safeTxHash of a confirmed queued transaction, or signed Safe transaction JSON.",
  createsBatchContext: true,
  args: [
    { name: "safe", type: "address", description: "Safe address" },
    {
      name: "proposal",
      supportsSmartBlock: true,
      type: ["block", "bytes32", "string"],
      description:
        "Commands, `cancel` to reject the pending transaction, the safeTxHash of a queued transaction, or Safe transaction JSON",
    },
  ],
  opts: [
    {
      name: "salt",
      type: "bytes32",
      description:
        "Smart-batch storage salt for reproducible offline signing (block forms with !)",
    },
    {
      name: "nonce",
      type: "number",
      description:
        "Nonce of the pending transaction to cancel (defaults to the on-chain nonce, the only one that can execute)",
    },
    {
      name: "gas",
      type: "number",
      description:
        "Gas limit of the execTransaction call, for calls the RPC cannot estimate (e.g. cross-chain ones)",
    },
    HASH_OPT,
    ...ALLOW_OPTS,
  ],
  async run(
    module: Safe,
    { safe: { value: safe }, proposal },
    { opts, interpreters, node, report },
  ) {
    const chainId = await module.getChainId();
    const cancel = isCancelKeyword(node.args[1]);
    if (!cancel && opts.nonce !== undefined)
      throw new ErrorException(
        "--nonce only applies to cancel: a command block runs at the on-chain nonce, and a queued transaction or Safe transaction JSON fixes its own",
      );
    const input = cancel
      ? undefined
      : classifySafeInput(proposal, { chainId, safe });
    if (input?.kind === "signable" && input.signable.kind === "message")
      throw new ErrorException(
        "a Safe message is not executed; read its signature with @safe:signature",
      );
    if (input)
      acceptSafeInput(input, ["block", "txHash", "signable"], "safe:execute");
    if (
      opts.salt?.value !== undefined &&
      !(input?.kind === "block" && input.block.smart)
    )
      throw new ErrorException("--salt requires a smart block (!(...))");
    // A smart batch sends its calls together: none has a gas limit of its
    // own. Refused before anything is built or recorded.
    if (interpreters.batchContext?.smartState && opts.gas !== undefined)
      throw new ErrorException(
        "--gas does not apply inside a smart batch, whose calls are sent as one transaction",
      );
    const client = await module.getClient();

    // Hash form: a queued transaction, rebuilt from the service data and
    // refused unless it hashes back to the requested safeTxHash, with its
    // owner confirmations (EIP-712 and owner Safe signatures). From here on
    // it is authorized exactly like Safe transaction JSON.
    let queued: SafeSignable | undefined;
    if (input?.kind === "txHash") {
      await assertSafeVersion(client, safe);
      const { signable, serviceTx } = await fetchQueuedSignable(
        module,
        chainId,
        safe,
        input,
      );
      if (serviceTx?.isExecuted)
        throw new ErrorException(
          `Safe transaction ${input.hash} has already been executed`,
        );
      expectKind(signable, "transaction");
      queued = signable;
    }

    // Authorization comes from the signatures, on-chain approveHash
    // approvals, and the executor itself when it is an owner. A command block
    // is built at the current on-chain nonce; only a safeTxHash, or a
    // rejection the executor cannot authorize alone, contacts the Safe
    // Transaction Service.
    await assertSafeVersion(client, safe);
    // The chain still answers what the Safe was before the executions
    // already collected (a batch is built before it runs): this one is due
    // after them, and is built and reviewed against what they leave.
    const pending = pendingOf(module, interpreters, chainId, safe);
    const refusal = pendingRefusal(pending, safe);
    if (refusal) throw new ErrorException(refusal);
    const imported =
      queued ?? (input?.kind === "signable" ? input.signable : undefined);
    if (imported) expectKind(imported, "transaction");
    const actions =
      input?.kind === "block"
        ? await interpretSafeBlock(
            module,
            safe,
            input.block,
            "safe:execute",
            interpreters,
            { salt: opts.salt?.value, sentWithEnclosing: true },
          )
        : undefined;
    if (actions?.length === 0) return;
    // Whoever calls execTransaction: the wallet, or inside a block the
    // account the block's calls are sent from (a batch's sender, the Safe of
    // an enclosing safe:execute).
    const executor = await module.getSender();
    const earlier = pending.executions;
    const signable = cancel
      ? await executableRejection(module, safe, opts.nonce, executor, pending)
      : (imported ??
        transactionSignable(
          chainId,
          safe,
          buildSafeTx(
            actions!,
            (await getSafeNonce(client, safe)) + earlier,
            await batchDeployment(client, actions!, safe),
          ),
        ));
    expectKind(signable, "transaction");
    expectHash(signable, opts.hash);
    // The executor's own approval makes executing the act that authorizes
    // the transaction: it is reviewed then, and refused on blocking
    // findings, whoever wrote it.
    const review = await gateSignable(module, signable, opts, "safe:execute", {
      report,
      competing: cancel || input?.kind === "txHash",
      executor,
      enforce: executorCompletes,
      pending,
    });
    if (!review.ready) {
      // The sender counts as a signature only as an owner: say so when it
      // is not one, which is why a 1-of-1 Safe would not execute.
      const notOwner =
        review.readiness === "insufficient-signatures" &&
        !review.chain.owners?.some(
          (o) => o.toLowerCase() === executor.toLowerCase(),
        )
          ? `; the sender ${truncateAddress(executor)} is not an owner of this Safe, so it cannot sign by sending the transaction`
          : "";
      throw new ErrorException(
        `Safe transaction is not ready: ${review.readiness} (current on-chain nonce ${review.chain.nonce}${earlier ? `, after which ${earlier} earlier execution${earlier === 1n ? "" : "s"} of the Safe ${earlier === 1n ? "is" : "are"} collected here` : ""}; ${review.signatures.filter((s) => s.status === "valid").length} of ${review.chain.threshold} required owner signatures${notOwner})${review.readiness === "insufficient-signatures" ? "; collect signatures with safe:confirm or safe:confirm-offline, or on-chain confirmations with safe:confirm-onchain" : ""}`,
      );
    }
    recordExecution(module, interpreters, chainId, safe, review.after);
    // The simulated service sees the execution, as the real one would.
    if (interpreters.simulation) markSimulatedExecuted(module, signable);
    return report
      .task(
        imported || cancel
          ? phrase("Execute $signable", { signable: signableTitle(signable) })
          : phrase("Execute as Safe $safe", { safe }),
      )
      .send(
        "execute it",
        {
          ...encodeExecTransaction(
            safe,
            signable.tx,
            review.packedSignatures,
            signable.safeTxHash,
          ),
          ...(review.executorSigned ? { from: executor } : {}),
          ...(opts.gas !== undefined ? { gas: BigInt(String(opts.gas)) } : {}),
          // Wrapping a call that crosses chains makes the Safe's transaction
          // one: a gateway prices it (see `TransactionAction.crossChain`).
          // A queued transaction is known by its calls: one to a cross-chain
          // proxy, by the chain's registry, anywhere in its batches.
          ...(actions?.some((a) => isTransactionAction(a) && a.crossChain) ||
          (!actions && (await callsCrossChainProxy(chainId, signable, client)))
            ? { crossChain: true }
            : {}),
          executionPlan: smartPlanFor(actions),
        },
        { noun: "execution" },
      );
  },
});
