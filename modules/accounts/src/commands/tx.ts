import {
  type Action,
  type BlockExpressionNode,
  ControlFlowSignal,
  defineCommand,
  isBatchedAction,
  isNum,
  isSmartBatchAction,
  isTransactionAction,
  NodeType,
  type TransactionAction,
  withSender,
  words,
} from "@evmcrispr/sdk";
import type { SmartBatchPlan } from "@evmcrispr/sdk/onchain";
import { prepareSmartAccountTransaction } from "@evmcrispr/sdk/onchain/compiler";
import { type Address, type Hex, isAddress, isAddressEqual } from "viem";
import type Accounts from "..";
import {
  clients,
  nativeFrames,
  stageNativePreview,
  userOperation,
} from "../actions";
import { verifyAccount } from "../inspect";
import { payments } from "../native";
import {
  execution,
  prepareUserOperation,
  type UserOperationRequest,
} from "../user-operation";

export default defineCommand<Accounts>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "Account transactions need independent review and cannot run inside a smart batch.",
  },
  name: "tx",
  description:
    "Submit an atomic ERC-4337 operation or review local Frames payments from a qualified session wallet.",
  args: [
    {
      name: "account",
      type: "address",
      description: "The deployed account that executes the calls and pays gas",
    },
    {
      name: "block",
      type: "block",
      description: "Calls or batches in execution order",
    },
  ],
  opts: [
    {
      name: "via",
      type: "string",
      description: "Explicit route, numeric 4337 or literal frames",
    },
    {
      name: "validator",
      type: "address",
      description:
        "Require this installed validator instead of the default authority",
    },
    {
      name: "signers",
      type: "array",
      description: "Exactly the threshold of selected signer addresses",
    },
    {
      name: "quote",
      type: "bytes",
      description: "Frozen terms from a previous review, requires --max-fee",
    },
    {
      name: "max-fee",
      type: "number",
      description: "Upper bound on total gas cost in wei",
    },
    {
      name: "sign-only",
      type: "bool",
      description: "Sign with the connected wallet without submitting",
    },
    {
      name: "signatures",
      type: "array",
      description: "Other selected owners’ signatures for the same quote",
    },
  ],
  batchable: false,
  createsBatchContext: "groups",
  async run(module, { account, block }, { opts, interpreters, report, node }) {
    if (new Set(node.opts.map((o) => o.name)).size !== node.opts.length)
      throw Error("Duplicate accounts:tx option");
    const frames =
      opts.via === "frames" &&
      node.opts.find((o) => o.name === "via")?.value.type === NodeType.Bareword;
    if (!frames && !(isNum(opts.via) && String(opts.via) === "4337"))
      throw Error("accounts:tx requires --via 4337 or --via frames");
    if (frames && !module.native)
      throw Error("--via frames requires a local Frames host");
    if (!frames && module.native)
      throw Error("ERC-4337 requires a separate host from local Frames");
    if (
      frames &&
      node.opts.some((o) =>
        ["quote", "sign-only", "signatures"].includes(o.name),
      )
    )
      throw Error("Local Frames cannot use ERC-4337 signing or quote options");
    const signOnly = opts["sign-only"] === true;
    if (node.eventCaptures?.length)
      throw Error("Event captures on accounts:tx are unsupported");
    if (signOnly && node.txCaptures?.length)
      throw Error("Signing alone cannot produce a transaction hash");
    const signatures: Hex[] = opts.signatures ?? [];
    if (
      opts.signers?.some((s: unknown) => typeof s !== "string" || !isAddress(s))
    )
      throw Error("Expected signer addresses");
    if (opts.signatures && (!opts.quote || signOnly || !signatures.length))
      throw Error("--signatures requires --quote and submission");
    const chainId = await module.getChainId();
    if (frames && chainId !== 31337)
      throw Error("Local Frames requires chain 31337");
    const lines = new WeakMap<Action, number>();
    // The block restores @me even on throw. withSender separately restores
    // an enclosing @sender override. No action callback runs while collecting.
    const inner: Action[] = await withSender(module, account, () =>
      interpreters.interpretNode(block as BlockExpressionNode, {
        batchContext: {
          name: "accounts:tx",
          hasActions: false,
          acceptsGroups: true,
          lines,
        },
        blockInitializer: async () =>
          module.context.setConnectedAccount(account),
      }),
    ).catch((error) => {
      if (error instanceof ControlFlowSignal)
        throw Error("Control flow cannot leave accounts:tx");
      throw error;
    });
    if (frames) {
      const action = nativeFrames.create({
        chainId,
        from: account,
        data: {
          sessionId: module.native!.sessionId,
          account,
          calls: payments(inner, account),
          maxFeeWei: String(opts["max-fee"] ?? ""),
          ...(opts.signers !== undefined ? { signers: opts.signers } : {}),
          ...(opts.validator !== undefined
            ? { validator: opts.validator }
            : {}),
        },
      });
      if (interpreters.simulation) {
        stageNativePreview(action, module.native!, module.context.signal);
        return report
          .task(words`Preview local Frames payments from ${account}`)
          .send("preview payments", action);
      }
      return report
        .task(words`Pay from ${account} via local Frames`)
        .send("submit payments", action);
    }
    const calls: TransactionAction[] = [];
    const labels: string[] = [];
    const plans: SmartBatchPlan[] = [];
    const { rpc, bundler } = clients(
      await module.getClient(),
      interpreters.simulation
        ? undefined
        : module.context.getBundlerTransport?.(chainId),
    );
    function add(call: TransactionAction, group = "") {
      calls.push(call);
      labels.push(
        group +
          (lines.has(call)
            ? `line ${lines.get(call)}`
            : `call ${calls.length}`),
      );
    }
    for (const action of inner) {
      if (isTransactionAction(action)) add(action);
      else if (
        isBatchedAction(action) &&
        action.chainId === chainId &&
        isAddressEqual(action.from, account)
      ) {
        for (const call of action.actions)
          add(call, `batch ${lines.get(action) ?? ""}, `);
      } else if (isSmartBatchAction(action)) {
        const { plan } = action;
        if (
          plan.crossChain ||
          plan.chainId !== chainId ||
          !isAddressEqual(plan.account, account)
        )
          throw Error("Unsupported smart batch context");
        const lowered = await prepareSmartAccountTransaction(rpc, plan);
        plans.push(plan);
        const group = `smart batch line ${lines.get(action)}, `;
        for (const call of isTransactionAction(lowered)
          ? [lowered]
          : lowered.actions)
          add(call, group);
      } else throw Error("Unsupported action in accounts:tx");
    }
    const request: UserOperationRequest = {
      chainId,
      account: account as Address,
      calls,
      validator: opts.validator,
      signers: opts.signers,
      quote: opts.quote,
      maxFeeWei:
        opts["max-fee"] === undefined ? undefined : BigInt(opts["max-fee"]),
    };
    const fields = { request, labels, plans };
    if (interpreters.simulation) {
      const profile = await verifyAccount(
        rpc,
        chainId,
        account,
        request.validator,
      );
      const callData = execution(request);
      if (signOnly)
        return report
          .task("Skip sign-only request")
          .carry(inner, "No signature or execution")
          .done("No signature or execution in simulation");
      const action = userOperation.create({
        from: account,
        chainId,
        data: { ...fields, preview: { profile, callData } },
      });
      return report
        .task(words`Preview execution from ${account}`)
        .send("run the calls", action);
    }
    const prepared = await prepareUserOperation(rpc, request, bundler);
    const signer = await module.getConnectedAccount();
    const action = userOperation.create({
      from: account,
      chainId,
      data: { ...fields, prepared, signer, signOnly, signatures },
    });
    if (signOnly)
      return report
        .task(words`Sign a UserOperation from ${account}`)
        .carry(inner, "Signed only, no execution")
        .send("sign only", action, { noun: "signature" })
        .done("Signed without submission");
    return report
      .task(words`Send a UserOperation from ${account}`)
      .send("sign and submit", action, { noun: "UserOperation" });
  },
});
