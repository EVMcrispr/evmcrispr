import type { Action, CommandContext, Task } from "@evmcrispr/sdk";
import { defineCommand, ErrorException, phrase } from "@evmcrispr/sdk";
import type Safe from "..";
import { batchDeployment } from "../addresses";
import {
  acceptSafeInput,
  assertSafeVersion,
  buildSafeTx,
  classifySafeInput,
  getNextNonce,
  getSafeNonce,
  interpretSafeBlock,
  smartPlanFor,
} from "../utils";
import { ALLOW_OPTS, HASH_OPT } from "../utils/assess";
import { proposalReading } from "../utils/follow";
import { gateSignable } from "../utils/gate";
import { safeUint } from "../utils/offline";
import {
  isCancelKeyword,
  postToService,
  queueLinks,
  rejectionSignable,
  resolveProposer,
} from "../utils/queue";
import { signableTitle } from "../utils/sign";
import {
  contentMessageSignable,
  expectHash,
  hasSimulatedConfirmation,
  type SafeSignable,
  transactionSignable,
} from "../utils/signables";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "propose",
  description:
    "Queue a Safe transaction, rejection or Safe message on the Safe Transaction Service: a command block, cancel or a message, signed by the wallet as an owner (its confirmation) or a delegate, or signed JSON.",
  batchable: false,
  createsBatchContext: true,
  args: [
    { name: "safe", type: "address", description: "Safe address" },
    {
      name: "proposal",
      supportsSmartBlock: true,
      type: ["block", "string"],
      description:
        "Commands composing the transaction, `cancel` (with --nonce) to reject a pending one, a message (text or EIP-712 typed data), or signed Safe transaction or Safe message JSON",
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
      exactInteger: true,
      type: "number",
      description:
        "Safe nonce for a command block (defaults to the next free service nonce), or of the pending transaction to cancel",
    },
    {
      name: "origin",
      type: "string",
      description: "Origin tag shown in the Safe UI",
    },
    {
      name: "via",
      type: "address",
      description:
        "Owner Safe to sign through, when you own several owner Safes",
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
    // The wallet's signature proposes it: an owner's is its confirmation,
    // a delegate's vouches for it in the Safe web app. Both are reviewed.
    if (isCancelKeyword(node.args[1])) {
      const rejection = await rejectionSignable(module, safe, opts.nonce);
      expectHash(rejection, opts.hash);
      const proposedBy = await resolveProposer(module, safe, opts.via?.value);
      await gateSignable(module, rejection, opts, "safe:propose", {
        report,
        competing: true,
      });
      return post(module, { interpreters, report }, rejection, {
        origin: opts.origin?.value ?? "evmcrispr",
        via: opts.via?.value,
        proposedBy,
      });
    }
    const input = classifySafeInput(proposal, { chainId, safe });
    if (input.kind === "nested")
      throw new ErrorException(
        `this JSON belongs to Safe ${input.parent.safe}: to approve it as its owner Safe, run safe:confirm, safe:confirm-offline or safe:confirm-onchain on Safe ${input.parent.safe}; the owner Safe is found automatically`,
      );
    acceptSafeInput(input, ["block", "signable", "content"], "safe:propose");
    if (
      opts.salt?.value !== undefined &&
      !(input.kind === "block" && input.block.smart)
    )
      throw new ErrorException("--salt requires a smart block (!(...))");
    if (input.kind !== "block" && opts.nonce !== undefined)
      throw new ErrorException(
        "--nonce only applies to a command block; Safe transaction JSON already fixes its nonce",
      );
    const actions =
      input.kind === "block"
        ? await interpretSafeBlock(
            module,
            safe,
            input.block,
            "safe:propose",
            interpreters,
            { salt: opts.salt?.value },
          )
        : undefined;
    if (actions?.length === 0) return;
    const client = await module.getClient();
    await assertSafeVersion(client, safe);

    const signable: SafeSignable =
      input.kind === "signable"
        ? input.signable
        : input.kind === "content"
          ? contentMessageSignable(chainId, safe, input.content)
          : transactionSignable(
              chainId,
              safe,
              buildSafeTx(
                actions!,
                opts.nonce !== undefined
                  ? safeUint(opts.nonce, "nonce")
                  : await getNextNonce(module, client, chainId, safe),
                await batchDeployment(client, actions!, safe),
              ),
            );
    expectHash(signable, opts.hash);
    if (signable.kind === "message" && signable.content === undefined)
      throw new ErrorException(
        "this Safe message has no text or typed-data content (it signs another Safe's signing bytes), which the Safe Transaction Service cannot accept; collect its signatures with safe:confirm-offline",
      );
    if (signable.kind === "transaction") {
      const chainNonce = await getSafeNonce(client, safe);
      if (signable.tx.nonce < chainNonce)
        throw new ErrorException(
          `Safe nonce ${signable.tx.nonce} is already consumed (current on-chain nonce ${chainNonce})`,
        );
    }
    // Only postable signatures avoid a new wallet request. An incomplete
    // owner Safe signature still requires review before signing.
    const simulatedConfirmation =
      interpreters.simulation && hasSimulatedConfirmation(proposal);
    const proposedBy =
      signable.signatures.length || simulatedConfirmation
        ? undefined
        : await resolveProposer(module, safe, opts.via?.value);
    const review = await gateSignable(module, signable, opts, "safe:propose", {
      report,
      competing: signable.kind === "transaction",
      enforce: (review) =>
        !simulatedConfirmation &&
        !signable.signatures.some((s) => typeof s === "string") &&
        !review.signatures.some(
          (s) => s.type === "contract" && s.status === "valid",
        ),
    });
    const task = await post(module, { interpreters, report }, signable, {
      origin: opts.origin?.value ?? "evmcrispr",
      executionPlan: smartPlanFor(actions),
      reviewedSignatures: review.signatures,
      simulatedConfirmation,
      via: opts.via?.value,
      proposedBy,
    });
    // The block's actions are sent when the Safe executes the proposal:
    // what follows them (a TWAP inside) waits for it. Smart blocks lower to
    // new actions, so the collected inner ones are carried too.
    const inner = [
      ...new Set<Action>([
        ...(interpreters.provenance?.collected ?? []),
        ...(actions ?? []),
      ]),
    ];
    return inner.length ? task.carry(inner) : task;
  },
});

/** Posts the proposal. A transaction's task then holds the run until the
 *  Safe executes it or its nonce is used by another one. */
async function post(
  module: Safe,
  { interpreters, report }: Pick<CommandContext, "interpreters" | "report">,
  signable: SafeSignable,
  options: Omit<Parameters<typeof postToService>[3], "commandName" | "task">,
): Promise<Task> {
  const { chainId, safe } = signable;
  const task = report.task(
    phrase("$signable", { signable: signableTitle(signable) }),
    {
      links: report.simulation ? {} : queueLinks(chainId, safe),
    },
  );
  const request = { ...options, commandName: "safe:propose", task };
  if (signable.kind !== "transaction" || report.simulation)
    return task.done(
      await postToService(module, interpreters, signable, request),
    );

  // Searched for the execution from before the proposal is posted.
  const fromBlock = await (await module.getClient()).getBlockNumber({
    cacheTime: 0,
  });
  const posted = await postToService(module, interpreters, signable, request);
  const { nonce } = signable.tx;
  task.note(phrase("$posted, nonce $nonce", { posted, nonce }));
  return task.wait(
    1,
    proposalReading(module, {
      chainId,
      safe,
      safeTxHash: signable.safeTxHash,
      nonce,
      asDelegate: options.proposedBy?.kind === "delegate",
      fromBlock,
    }),
  );
}
