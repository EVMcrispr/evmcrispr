import type {
  Action,
  BatchedAction,
  BlockExpressionNode,
} from "@evmcrispr/sdk";
import {
  ControlFlowSignal,
  chainLabel,
  defineCommand,
  ErrorException,
  identifyChain,
  isBatchedAction,
  isSmartBatchAction,
  withSender,
  words,
} from "@evmcrispr/sdk";
import { lowerSmartBatch, verifySmartDeployment } from "@evmcrispr/sdk/onchain";
import { ERC7579_SMART_ABI } from "@evmcrispr/sdk/onchain/compiler";
import { frameSidecarOf } from "@evmcrispr/viem-frames";
import { type Address, isAddressEqual } from "viem";
import type Frames from "..";
import { frameAction, proofAction } from "../actions";
import type { ProofIntent } from "../frame-action";
import { gasOption, layoutFrames, requireLimits } from "../layout";
import { frameNetwork, isPostTxNetwork } from "../networks";
import { checkProofAccount, configured } from "../proof-account";

/**
 * A smart batch (`batch !(...)`) in the block, as the frames that run it: a
 * frame account calls the composable executor it installed (ERC-7579, type
 * 2), which calls back the account's `executeFromExecutor`. Its frames are
 * one atomic group.
 */
async function lowerSmartBatches(
  module: Frames,
  actions: Action[],
  account: Address | undefined,
  chainId: number,
  proof?: { lines: WeakMap<Action, number>; plans: ProofIntent["plans"] },
): Promise<Action[]> {
  if (!actions.some(isSmartBatchAction)) return actions;
  const out: Action[] = [];
  let start = 0;
  for (const action of actions) {
    if (!isSmartBatchAction(action)) {
      start += isBatchedAction(action) ? action.actions.length : 1;
      out.push(action);
      continue;
    }
    if (!account)
      throw new ErrorException(
        "A smart batch (batch !(...)) runs through an ERC-7579 account: send the frame transaction from one with --account",
      );
    const { plan } = action;
    if (!isAddressEqual(plan.account, account) || plan.chainId !== chainId)
      throw new ErrorException(
        `The smart batch runs from ${plan.account}, not the frame account ${account}: write it inside the frames:tx --account block`,
      );
    if (plan.route !== "executor")
      throw new ErrorException(
        "Only the executor route of a smart batch runs in a frame transaction",
      );
    if (proof) proof.plans.push({ start, plan });
    else {
      const client = await module.getClient();
      await verifySmartDeployment(client, plan);
      const installed = await client
        .readContract({
          address: account,
          abi: ERC7579_SMART_ABI,
          functionName: "isModuleInstalled",
          args: [2n, plan.executor, "0x"],
        })
        .catch(() => false);
      if (!installed)
        throw new ErrorException(
          `The frame account ${account} has not installed the smart-batch executor ${plan.executor}: install it first, in a frames:tx --account block, with exec ${account} "installModule(uint256,address,bytes)" 2 ${plan.executor} @bytes("" utf8)`,
        );
    }
    const lowered = lowerSmartBatch(plan).map((call) => ({
      ...call,
      from: account,
      chainId,
    }));
    if (proof) {
      const line = proof.lines.get(action);
      if (line) for (const call of lowered) proof.lines.set(call, line);
      start += lowered.length;
    }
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

export default defineCommand<Frames>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "A frame transaction is its own transaction; it cannot run inside a smart batch.",
  },
  name: "tx",
  description:
    "Send one EIP-8141 frame transaction with atomic `batch` groups on a frame devnet or through a host-configured ERC-8286 account.",
  args: [
    {
      name: "block",
      type: "block",
      description:
        "The transaction's frames in order: `exec`, `batch`, `default` and `verify`",
    },
  ],
  opts: [
    {
      name: "account",
      type: "address",
      description:
        "Frame account that sends the transaction and verifies its authorization",
    },
    {
      name: "validator",
      type: "address",
      description: "Installed validator for a host-configured ERC-8286 account",
    },
    {
      name: "max-fee",
      type: "number",
      description: "Total ERC-8286 gas fee cap in wei",
    },
    {
      name: "paymaster",
      type: "address",
      description: "Account that pays for the transaction",
    },
    {
      name: "paymaster-data",
      type: "bytes",
      description: "Data of the paymaster's pay frame",
    },
    {
      name: "gas",
      type: "number",
      description:
        "Execution gas of every call frame written without its own --gas",
    },
    {
      name: "state-gas",
      type: "number",
      description: "State gas limit of every body frame (200000 by default)",
    },
    {
      name: "max-fee-per-gas",
      type: "number",
      description:
        "Max fee per gas (EIP-1559); by default the node's, and nothing in a fork",
    },
    {
      name: "max-priority-fee-per-gas",
      type: "number",
      description: "Maximum priority fee in wei per gas, required for ERC-8286",
    },
    {
      name: "mempool",
      type: "string",
      description:
        "`alt` or `canonical`; by default `alt` where the network has an alt mempool, else `canonical`",
    },
  ],
  batchable: false,
  async run(module, { block }, { opts, interpreters, report, node }) {
    const chainNow = await module.getChainId();
    const account = opts.account as Address | undefined;
    const host = module.frameAccounts;
    if (host && new Set(node.opts.map((o) => o.name)).size !== node.opts.length)
      throw Error("Duplicate frames:tx option");
    const proof = !!(
      host && configured(host, account ?? (await module.getSender()))
    );
    if (
      !proof &&
      (opts.validator !== undefined || opts["max-fee"] !== undefined)
    )
      throw Error("ERC-8286 options require a configured account profile");
    if (proof) {
      if (
        !account ||
        opts.gas === undefined ||
        opts["max-fee"] === undefined ||
        opts["max-priority-fee-per-gas"] === undefined
      )
        throw Error(
          "ERC-8286 requires --account, --gas, --max-fee and --max-priority-fee-per-gas",
        );
      if (
        ["paymaster", "paymaster-data", "max-fee-per-gas", "mempool"].some(
          (name) => opts[name] !== undefined,
        )
      )
        throw Error(
          "ERC-8286 does not support sponsorship, --max-fee-per-gas or mempool routing",
        );
    }
    // Only the legacy routes use a mempool. Default to alt only on the
    // network itself (a local node on the same ID has no sidecar).
    const network = frameNetwork(chainNow);
    const onItself = async () =>
      (await identifyChain(chainNow, await module.getClient())) !== "other";
    const mempool = proof
      ? "canonical"
      : (opts.mempool ??
        ((!network || frameSidecarOf(network.chain)) && (await onItself())
          ? "alt"
          : "canonical"));
    if (mempool !== "alt" && mempool !== "canonical")
      throw new ErrorException(
        `--mempool is alt or canonical, not ${mempool}.`,
      );
    if (module.depth > 0)
      throw new ErrorException(
        "frames:tx cannot be nested in another frames:tx",
      );
    // post-verify writes the transaction's last frames: it is the block's
    // last statement, and there is one.
    const statements = (block as BlockExpressionNode).body;
    const checks = statements.filter((s) => s.name === "post-verify");
    if (
      checks.length > 1 ||
      (checks.length === 1 && statements.at(-1) !== checks[0])
    )
      throw new ErrorException(
        "post-verify goes last in frames:tx, once: move every check into one post-verify block at the end",
      );
    const stateGas =
      opts["state-gas"] === undefined
        ? undefined
        : gasOption(opts["state-gas"], "--state-gas");
    const gas =
      opts.gas === undefined ? undefined : gasOption(opts.gas, "--gas");

    const fee = (name: string) =>
      proof || opts[name] === undefined ? undefined : BigInt(opts[name]);
    const fees = {
      maxFeePerGas: fee("max-fee-per-gas"),
      maxPriorityFeePerGas: fee("max-priority-fee-per-gas"),
    };

    const lines = new WeakMap<Action, number>();
    const run = async () =>
      ((await interpreters.interpretNode(block as BlockExpressionNode, {
        batchContext: proof
          ? { name: "frames:tx", hasActions: false, acceptsGroups: true, lines }
          : interpreters.batchContext,
        blockInitializer: proof
          ? async () => module.context.setConnectedAccount(account!)
          : undefined,
      })) as Action[] | undefined) ?? [];

    module.depth++;
    if (proof && account && statements.length === 1)
      module.validatorContext = { node: statements[0]!, account };
    let actions: Action[];
    try {
      // The enclosing batch context, if any, is passed on as `eez:on` does:
      // the block's actions come back and nothing in it is sent on its own.
      actions = account ? await withSender(module, account, run) : await run();
    } catch (error) {
      if (proof && error instanceof ControlFlowSignal)
        throw Error("Control flow cannot leave frames:tx");
      throw error;
    } finally {
      module.depth--;
      module.validatorContext = undefined;
    }
    if (actions.length === 0) return;

    const sender = account ?? (await module.getSender());
    const chainId = await module.getChainId();
    if (proof && host) {
      if (chainId !== chainNow)
        throw Error("ERC-8286 chain changed during interpretation");
      const plans: ProofIntent["plans"] = [];
      const body = layoutFrames({
        actions: await lowerSmartBatches(module, actions, account, chainId, {
          plans,
          lines,
        }),
        proofLines: lines,
        sender,
        chainId,
        gas,
        stateGas,
      });
      const intent: ProofIntent = {
        body,
        plans,
        validator: opts.validator,
        verifyGas: gas!,
        fees: {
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
        },
      };
      const data = await checkProofAccount(
        host,
        { from: sender, chainId, data: intent },
        module.context.signal,
      );
      const action = proofAction.create({ from: sender, chainId, data });
      if (interpreters.simulation) module.stageSimulation?.(action);
      return report
        .task(words`Send ERC-8286 frames from ${sender}`)
        .send("send it", action, {
          noun: "frame transaction",
        });
    }
    const frames = layoutFrames({
      actions: await lowerSmartBatches(module, actions, account, chainId),
      gas,
      sender,
      chainId,
      paymaster: opts.paymaster,
      paymasterData: opts["paymaster-data"],
      stateGas,
      accountChecks: account !== undefined,
    });
    if (frames.some((f) => f.mode === "postTx") && !isPostTxNetwork(chainId))
      throw new ErrorException(
        `post-verify runs only on the Hegota devnet (the frame network whose client runs POST_TX frames), not on ${chainLabel(chainId)}: write it in a transaction for hegotaDevnet`,
      );
    // A frame account's transaction is signed once, exactly as sent, so
    // nothing sizes its frames: each one must carry its limits. A plain
    // sender's are checked when it is sent (nothing sizes them yet either).
    if (account) requireLimits(frames);
    return report.task(words`Send a frame transaction from ${sender}`).send(
      "send it",
      frameAction.create({
        chainId,
        from: sender,
        data: {
          frames,
          mempool,
          ...((fees.maxFeePerGas !== undefined ||
            fees.maxPriorityFeePerGas !== undefined) && { fees }),
          ...(account && {
            account: {
              kind: "frame-account",
              owner: await module.getConnectedAccount(),
            },
          }),
        },
      }),
      { noun: "frame transaction" },
    );
  },
});
