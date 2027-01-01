import { defineCommand, ErrorException } from "@evmcrispr/sdk";
import type Safe from "..";
import { batchDeployment } from "../addresses";
import {
  acceptSafeInput,
  assertSafeVersion,
  buildSafeTx,
  classifySafeInput,
  getSafeNonce,
  interpretSafeBlock,
} from "../utils";
import { HASH_OPT } from "../utils/assess";
import { safeUint, stringifySafeTransaction } from "../utils/offline";
import { pendingOf, pendingRefusal } from "../utils/pending";
import { isCancelKeyword, rejectionSignable } from "../utils/queue";
import { logSafeSignable } from "../utils/sign";
import {
  bindSafeOutput,
  contentMessageSignable,
  expectHash,
  type SafeSignable,
  transactionSignable,
  withApproved,
} from "../utils/signables";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "The Safe and its nonce are read when the script is built; the command only prepares JSON and adds no call. Its block takes no smart block and no value resolved on-chain.",
  },
  name: "propose-offline",
  description:
    "Create an unsigned Safe transaction, rejection or Safe message without the Safe Transaction Service and bind its JSON to a variable, for owners to sign with safe:confirm-offline.",
  createsBatchContext: true,
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable that receives the unsigned JSON",
    },
    { name: "safe", type: "address", description: "Safe address" },
    {
      name: "proposal",
      supportsSmartBlock: true,
      type: ["block", "string"],
      description:
        "Commands composing the transaction, `cancel` (with --nonce) to reject a pending one, or a message (text or EIP-712 typed data)",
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
        "Safe nonce for a command block (defaults to the on-chain nonce, after the executions the script already collected), or of the pending transaction to cancel",
    },
    HASH_OPT,
  ],
  async run(
    module: Safe,
    { variable, safe: { value: safe }, proposal },
    { opts, interpreters, node, report },
  ) {
    const chainId = await module.getChainId();
    if (isCancelKeyword(node.args[2])) {
      const rejection = await rejectionSignable(module, safe, opts.nonce);
      expectHash(rejection, opts.hash);
      logSafeSignable(report, rejection);
      const output = stringifySafeTransaction(rejection);
      bindSafeOutput(module, variable, output);
      report.exact("Safe transaction to sign", output);
      return;
    }
    const input = classifySafeInput(proposal, { chainId, safe });
    if (input.kind === "nested")
      throw new ErrorException(
        `this JSON belongs to Safe ${input.parent.safe}: to approve it as its owner Safe, run safe:confirm-offline $tx ${input.parent.safe} $tx; the owner Safe is found automatically`,
      );
    acceptSafeInput(input, ["block", "content"], "safe:propose-offline");
    if (
      opts.salt?.value !== undefined &&
      !(input.kind === "block" && input.block.smart)
    )
      throw new ErrorException("--salt requires a smart block (!(...))");
    if (input.kind !== "block" && opts.nonce !== undefined)
      throw new ErrorException(
        "--nonce only applies to a command block; messages have no nonce",
      );
    let signable: SafeSignable;
    if (input.kind === "block") {
      // What earlier executions collected and have not sent: the block is
      // built on what they leave, at the nonce after them.
      const pending = pendingOf(module, interpreters, chainId, safe);
      const refusal = pendingRefusal(pending, safe);
      if (refusal) throw new ErrorException(refusal);
      const actions = await interpretSafeBlock(
        module,
        safe,
        input.block,
        "safe:propose-offline",
        interpreters,
        { salt: opts.salt?.value },
      );
      if (actions.length === 0) return;
      const client = await module.getClient();
      await assertSafeVersion(client, safe);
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
    } else {
      await assertSafeVersion(await module.getClient(), safe);
      signable = contentMessageSignable(chainId, safe, input.content);
    }
    expectHash(signable, opts.hash);
    // Carry what its approvals of other Safes' items approve, so whoever
    // reviews the JSON sees it.
    signable = withApproved(signable, (s, h) => module.approvedItem(s, h));
    logSafeSignable(report, signable);
    const output = stringifySafeTransaction(signable);
    bindSafeOutput(module, variable, output);
    report.exact("Safe transaction to sign", output);
  },
});
