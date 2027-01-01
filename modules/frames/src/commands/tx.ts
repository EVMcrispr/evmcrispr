import type {
  Action,
  BatchedAction,
  BlockExpressionNode,
} from "@evmcrispr/sdk";
import {
  ControlFlowSignal,
  defineCommand,
  ErrorException,
  isBatchedAction,
  isSmartBatchAction,
  withSender,
  words,
} from "@evmcrispr/sdk";
import { lowerSmartBatch } from "@evmcrispr/sdk/onchain";
import { type Address, isAddressEqual } from "viem";
import type Frames from "..";
import { proofAction } from "../actions";
import { checkDevnet0Action, requireDevnet0Account } from "../devnet0-fixture";
import type { ProofIntent } from "../frame-action";
import { gasOption, layoutFrames } from "../layout";
import { checkProofAccount, requireProfile } from "../proof-account";
import { requireOptions } from "./_options";

/**
 * A smart batch (`batch !(...)`) in the block, as the frames that run it: a
 * frame account calls the composable executor it installed (ERC-7579, type
 * 2), which calls back the account's `executeFromExecutor`. Its frames are
 * one atomic group.
 */
function lowerSmartBatches(
  actions: Action[],
  account: Address,
  chainId: number,
  proof: { lines: WeakMap<Action, number>; plans: ProofIntent["plans"] },
): Action[] {
  if (!actions.some(isSmartBatchAction)) return actions;
  const out: Action[] = [];
  let start = 0;
  for (const action of actions) {
    if (!isSmartBatchAction(action)) {
      start += isBatchedAction(action) ? action.actions.length : 1;
      out.push(action);
      continue;
    }
    const { plan } = action;
    if (!isAddressEqual(plan.account, account) || plan.chainId !== chainId)
      throw new ErrorException(
        `The smart batch runs from ${plan.account}, not the frame account ${account}: write it inside the frames:tx --account block`,
      );
    if (plan.route !== "executor")
      throw new ErrorException(
        "Only the executor route of a smart batch runs in a frame transaction",
      );
    proof.plans.push({ start, plan });
    const lowered = lowerSmartBatch(plan).map((call) => ({
      ...call,
      from: account,
      chainId,
    }));
    const line = proof.lines.get(action);
    if (line) for (const call of lowered) proof.lines.set(call, line);
    start += lowered.length;
    out.push(
      lowered.length === 1
        ? lowered[0]!
        : ({
            type: "batched",
            from: account,
            chainId,
            actions: lowered,
          } as BatchedAction),
    );
  }
  return out;
}

const command = defineCommand<Frames>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "A frame transaction is its own transaction; it cannot run inside a smart batch.",
  },
  name: "tx",
  description:
    "Send one EIP-8141 frame transaction with atomic `batch` groups through a host-configured ERC-8286 account.",
  args: [
    {
      name: "block",
      type: "block",
      description:
        "Calls and groups in order, including `exec`, `send`, `batch` and `default`",
    },
  ],
  opts: [
    {
      name: "account",
      type: "address",
      description:
        "Required ERC-8286 account configured by the host for the current chain",
    },
    {
      name: "validator",
      type: "address",
      description: "Installed validator for a host-configured ERC-8286 account",
    },
    {
      name: "max-fee",
      type: "number",
      description: "Required total gas fee cap in wei",
    },
    {
      name: "gas",
      type: "number",
      description:
        "Required execution gas for VERIFY and calls without their own --gas",
    },
    {
      name: "state-gas",
      type: "number",
      description: "State gas limit of every body frame (200000 by default)",
    },
    {
      name: "max-priority-fee-per-gas",
      type: "number",
      description: "Maximum priority fee in wei per gas, required for ERC-8286",
    },
  ],
  batchable: false,
  async run(module, { block }, { opts, interpreters, report }) {
    const account = opts.account as Address | undefined;
    if (
      !account ||
      opts.gas === undefined ||
      opts["max-fee"] === undefined ||
      opts["max-priority-fee-per-gas"] === undefined
    )
      throw Error(
        "ERC-8286 requires --account, --gas, --max-fee and --max-priority-fee-per-gas",
      );
    const chainId = await module.getChainId();
    const host = module.frameAccounts;
    const fixture = module.devnet0Fixture;
    if (fixture) requireDevnet0Account(fixture, account, chainId);
    else if (host) requireProfile(host, account, chainId);
    else throw Error("ERC-8286 requires a configured account profile");
    if (module.depth > 0)
      throw new ErrorException(
        "frames:tx cannot be nested in another frames:tx",
      );
    const statements = (block as BlockExpressionNode).body;
    const stateGas =
      opts["state-gas"] === undefined
        ? undefined
        : gasOption(opts["state-gas"], "--state-gas");
    const gas = gasOption(opts.gas, "--gas");
    const fees = {
      maxFeeWei: gasOption(
        opts["max-fee"],
        "--max-fee",
        "a total fee cap in wei",
      ),
      maxPriorityFeePerGasWei: gasOption(
        opts["max-priority-fee-per-gas"],
        "--max-priority-fee-per-gas",
        "a priority cap in wei per gas",
      ),
    };

    const lines = new WeakMap<Action, number>();
    const run = async () =>
      ((await interpreters.interpretNode(block as BlockExpressionNode, {
        batchContext: {
          name: "frames:tx",
          hasActions: false,
          acceptsGroups: true,
          lines,
        },
        blockInitializer: async () =>
          module.context.setConnectedAccount(account),
      })) as Action[] | undefined) ?? [];

    module.depth++;
    if (statements.length === 1)
      module.validatorContext = { node: statements[0]!, account };
    let actions: Action[];
    try {
      actions = await withSender(module, account, run);
    } catch (error) {
      if (error instanceof ControlFlowSignal)
        throw Error("Control flow cannot leave frames:tx");
      throw error;
    } finally {
      module.depth--;
      module.validatorContext = undefined;
    }
    if (actions.length === 0) return;

    if ((await module.getChainId()) !== chainId)
      throw Error("ERC-8286 chain changed during interpretation");
    const plans: ProofIntent["plans"] = [];
    const body = layoutFrames({
      actions: lowerSmartBatches(actions, account, chainId, { plans, lines }),
      lines,
      sender: account,
      chainId,
      gas,
      stateGas,
    });
    const intent = {
      from: account,
      chainId,
      data: { body, plans, validator: opts.validator, verifyGas: gas, fees },
    };
    const data = fixture
      ? await checkDevnet0Action(fixture, intent, module.context.signal)
      : await checkProofAccount(host!, intent, module.context.signal);
    const action = proofAction.create({ from: account, chainId, data });
    if (interpreters.simulation) module.stageSimulation?.(action);
    return report
      .task(words`Send ERC-8286 frames from ${account}`)
      .send("send it", action, { noun: "frame transaction" });
  },
});

export default requireOptions(command, [
  "account",
  "gas",
  "max-fee",
  "max-priority-fee-per-gas",
]);
