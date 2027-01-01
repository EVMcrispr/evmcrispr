import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  type Phrase,
  phrase,
} from "@evmcrispr/sdk";
import { isAddressEqual } from "viem";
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
  getThreshold,
  interpretSafeBlock,
  preValidatedSignature,
  safeAbi,
} from "../utils";
import { ALLOW_OPTS, HASH_OPT } from "../utils/assess";
import { gateSignable } from "../utils/gate";
import { resolveOwnerPath, signsAlone, signThrough } from "../utils/nested";
import { safeUint } from "../utils/offline";
import {
  isApproved,
  pendingOf,
  pendingRefusal,
  recordApproval,
  recordExecution,
} from "../utils/pending";
import { signableTitle, signatureTask } from "../utils/sign";
import {
  expectHash,
  expectKind,
  type SafeSignable,
  serviceSignature,
  signableHashes,
  transactionSignable,
} from "../utils/signables";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "The Safe, the item and its approvals are read when the script is built, and the approval joins the smart batch as one fixed call.",
  },
  name: "confirm-onchain",
  description:
    "Confirm a Safe transaction or Safe message on-chain with approveHash, as an owner or through an owner Safe you complete alone, instead of signing it off-chain.",
  createsBatchContext: true,
  args: [
    { name: "safe", type: "address", description: "Safe address" },
    {
      name: "target",
      type: ["block", "bytes32", "string"],
      description:
        "Commands composing the transaction to confirm, the safeTxHash of a queued transaction (safeMessageHash with --message), or Safe transaction or Safe message JSON",
    },
  ],
  opts: [
    {
      name: "message",
      type: "bool",
      description: "The hash is a safeMessageHash, not a safeTxHash",
    },
    {
      name: "via",
      type: "address",
      description:
        "Owner Safe to confirm through, when you own several owner Safes",
    },
    {
      name: "nonce",
      exactInteger: true,
      type: "number",
      description:
        "Safe nonce of the transaction a command block composes (defaults to the on-chain nonce, after the executions the script already collected)",
    },
    HASH_OPT,
    ...ALLOW_OPTS,
  ],
  async run(
    module: Safe,
    { safe: { value: safe }, target },
    { opts, interpreters, report },
  ) {
    const chainId = await module.getChainId();
    const input = classifySafeInput(target, {
      chainId,
      safe,
      message: opts.message,
    });
    acceptSafeInput(
      input,
      ["block", "txHash", "messageHash", "signable"],
      "safe:confirm-onchain",
    );
    if (input.kind !== "block" && opts.nonce !== undefined)
      throw new ErrorException(
        "--nonce only applies to a command block; a queued transaction or Safe transaction JSON fixes its own",
      );
    const client = await module.getClient();
    await assertSafeVersion(client, safe);
    // The review refuses a consumed nonce along with the other checks,
    // counting the executions already collected and not yet sent.
    const pending = pendingOf(module, interpreters, chainId, safe);
    const refusal = pendingRefusal(pending, safe);
    if (refusal) throw new ErrorException(refusal);
    let signable: SafeSignable;
    if (input.kind === "block") {
      // The transaction is the one these commands compose, at this nonce:
      // nothing is fetched, so it need not be queued anywhere yet.
      const actions = await interpretSafeBlock(
        module,
        safe,
        input.block,
        "safe:confirm-onchain",
        interpreters,
      );
      if (actions.length === 0) return;
      signable = transactionSignable(
        chainId,
        safe,
        buildSafeTx(
          actions,
          opts.nonce !== undefined
            ? safeUint(opts.nonce, "nonce")
            : (await getSafeNonce(client, safe)) + pending.executions,
          await batchDeployment(client, actions, safe),
        ),
      );
    }
    // Confirm only what the fetched data hashes to: a bare hash would hide
    // what the approval authorizes.
    else
      signable =
        input.kind === "signable"
          ? input.signable
          : (await fetchQueuedSignable(module, chainId, safe, input)).signable;
    expectHash(signable, opts.hash);
    await gateSignable(module, signable, opts, "safe:confirm-onchain", {
      report,
      competing: input.kind === "txHash",
      pending,
    });
    const hash = signableHashes(signable).finalHash;
    // A transaction carrying this approval is reviewed by what it approves.
    module.rememberApproved(hash, signable);

    // approveHash counts for whoever sends it: the connected account, or an
    // enclosing Safe's block — directly or through an owner Safe.
    const account = await module.getSender();
    const path = await resolveOwnerPath(module, safe, account, opts.via?.value);
    const approver = path[1] ?? account;
    const approved = isApproved(pending, approver, hash)
      ? 1n
      : await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "approvedHashes",
          args: [approver, hash],
        });
    if (approved > 0n) {
      report.note(
        phrase("$approver already confirmed $hash on-chain", {
          approver,
          hash,
        }),
      );
      return;
    }
    const approve = encodeAction(safe, "approveHash(bytes32)", [hash]);
    const title = phrase("Confirm $signable", {
      signable: signableTitle(signable),
    });
    const confirm = (title: Phrase, action: Action) =>
      report
        .task(title)
        .send("approve its hash", action, { noun: "confirmation" });
    if (path.length === 1) {
      recordApproval(module, interpreters, chainId, safe, approver, hash);
      return confirm(title, approve);
    }

    // Through an owner Safe: it sends approveHash in a transaction of its
    // own, which the connected account can only complete alone.
    const ownerSafe = path[1];
    if (
      (await getThreshold(client, ownerSafe)) !== 1n ||
      !(await signsAlone(client, path.slice(1)))
    )
      throw new ErrorException(
        `owner Safe ${ownerSafe} needs more signatures than yours to confirm on-chain: queue its confirmation with safe:confirm, or collect the signatures with safe:confirm-offline`,
      );
    const wallet = await module.getConnectedAccount(true);
    if (path.length > 2 && !isAddressEqual(account, wallet))
      throw new ErrorException(
        "inside a Safe block, safe:confirm-onchain confirms as that Safe or one Safe it directly owns",
      );
    // The owner Safe's confirmation is a transaction of its own, due after
    // the executions of it already collected.
    const ownerPending = pendingOf(module, interpreters, chainId, ownerSafe);
    const ownerRefusal = pendingRefusal(ownerPending, ownerSafe);
    if (ownerRefusal) throw new ErrorException(ownerRefusal);
    const confirmation = transactionSignable(
      chainId,
      ownerSafe,
      buildSafeTx(
        [approve],
        (await getSafeNonce(client, ownerSafe)) + ownerPending.executions,
        await batchDeployment(client, [approve], ownerSafe),
      ),
    );
    expectKind(confirmation, "transaction");
    // The sender of execTransaction approves by sending it.
    const signatures =
      path.length === 2
        ? preValidatedSignature(account)
        : await (async () => {
            const task = signatureTask(report, confirmation);
            const { owner, signature } = await signThrough(
              module,
              interpreters,
              confirmation,
              path.slice(1),
              { commandName: "safe:confirm-onchain", task },
            );
            const packed = await serviceSignature(chainId, owner, signature);
            task.done("Signed");
            return packed;
          })();
    recordApproval(module, interpreters, chainId, safe, approver, hash);
    recordExecution(module, interpreters, chainId, ownerSafe);
    return confirm(
      phrase("$title as owner Safe $ownerSafe", { title, ownerSafe }),
      encodeExecTransaction(
        ownerSafe,
        confirmation.tx,
        signatures,
        confirmation.safeTxHash,
      ),
    );
  },
});
