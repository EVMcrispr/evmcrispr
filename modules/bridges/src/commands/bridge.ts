import {
  chainLabel,
  chainName,
  defineCommand,
  ErrorException,
  Num,
  phrase,
  resolveChainId,
  tokenAmountFormatter,
  unwrap,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  approvalsFor,
  getSmartCompileContext,
  isRuntimeValue,
  parseAmount,
  snapshotSmartAmount,
} from "@evmcrispr/sdk/onchain";
import { maxUint256, parseAbiItem, zeroAddress } from "viem";
import type Bridges from "..";
import { resolveAdapter } from "../adapters/registry";
import type { BridgeFeeQuote } from "../adapters/types";
import { transferTitle } from "../utils/follow";
import { transferTask } from "../utils/transfer";

const balanceOfAbi = parseAbiItem(
  "function balanceOf(address owner) view returns (uint256)",
);

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "bridge",
  primaryCall: -1,
  description:
    "Send tokens from the current chain to another chain, approving the bridge automatically when needed. The adapter defaults to CCTPv2 for native USDC, Across for other tokens, and the canonical bridge between an L2 and mainnet. Goes on once the transfer arrives or can be claimed, or at once with --async true.",
  outputs: [
    {
      name: "transfer",
      type: "task",
      description:
        "The transfer, or its transaction hash where a text is asked for. With --async true, `wait for` waits until it arrives or can be claimed, and in a simulation it can `deliver`, or be `ready` when it has to be claimed",
    },
  ],
  args: [
    {
      name: "amount",
      runtime: true,
      snapshot: true,
      type: "number",
      description: "Amount to bridge, in base units (wei)",
    },
    {
      name: "token",
      type: "address",
      description:
        "Token to bridge (use @token(SYM); the native token resolves to the zero address)",
    },
    { name: "to", type: "keyword" },
    {
      name: "destChain",
      type: "chain",
      description: "Destination chain name or id (e.g. optimism, base, 8453)",
    },
  ],
  opts: [
    {
      name: "receiver",
      runtime: true,
      snapshot: true,
      type: "address",
      description:
        "Recipient on the destination chain (defaults to the connected account)",
    },
    {
      name: "using",
      type: "bridge-adapter",
      description:
        "Adapter: CCTPv2, Across, NativeBridge, LayerZero or CCIP (default: the best adapter for the token and lane)",
    },
    {
      name: "max-fee",
      type: "number",
      description:
        "Abort when the bridge fee, in base units of <token>, exceeds this bound",
    },
    {
      name: "remote-token",
      type: "address",
      description:
        "Destination-chain address of <token> (NativeBridge ERC-20 transfers only)",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
    {
      name: "async",
      type: "bool",
      description:
        "Go on once it is sent, and not when it arrives or can be claimed. An atomic block and a withdrawal that takes days need it",
    },
  ],
  waits: "until the transfer arrives or can be claimed",
  completions: allowanceCompletions(),
  async run(
    module: Bridges,
    { amount, token: { value: token }, destChain },
    { opts, interpreters, report, output, waits },
  ) {
    const srcChainId = await module.getChainId();
    const dstChainId = resolveChainId(destChain);
    if (srcChainId === dstChainId) {
      throw new ErrorException(
        `already on ${chainLabel(srcChainId)}; there is nothing to bridge`,
      );
    }

    const amountIn = parseAmount(amount, module);
    const maxFee =
      opts["max-fee"] === undefined
        ? undefined
        : Num(opts["max-fee"]).toBigInt();
    if (maxFee !== undefined && (maxFee < 0n || maxFee > maxUint256))
      throw new ErrorException("--max-fee must be a non-negative uint256");

    const owner = await module.getSender();
    const recipient = unwrap(opts.receiver) ?? owner;

    if (getSmartCompileContext(module)) {
      const adapter = await resolveAdapter(module, opts.using?.toString(), {
        srcChainId,
        dstChainId,
        token,
      });
      if (
        !adapter.buildSmartBridge &&
        (isRuntimeValue(amountIn) || isRuntimeValue(recipient))
      )
        throw new ErrorException(
          `${adapter.name} requires a build-time external quote and cannot compile runtime bridge inputs`,
        );
      if (adapter.buildSmartBridge) {
        const resolved = await snapshotSmartAmount(module, amountIn);
        const plan = await adapter.buildSmartBridge(
          module,
          {
            srcChainId,
            dstChainId,
            token,
            amount: resolved,
            from: owner,
            recipient,
          },
          { interpreters, opts, report, maxFee },
        );
        const approvals = await approvalsFor(
          module,
          {
            token: plan.approvalToken ?? token,
            owner,
            spender: plan.approvalTarget,
            amount: plan.approvalAmount ?? resolved,
          },
          opts,
        );
        return report
          .task(transferTitle("Bridge", adapter, srcChainId, dstChainId))
          .send("approve", approvals, { noun: "approval" })
          .send("send", plan.actions, { noun: "transfer" });
      }
    }
    if (isRuntimeValue(recipient))
      throw new ErrorException("runtime recipient requires a smart batch");
    if (isRuntimeValue(amountIn))
      throw new ErrorException("runtime amount requires a smart batch");

    // Pre-check the sender's balance so a doomed bridge fails with a real
    // message instead of a bare on-chain revert. The read reflects already
    // executed state only, so it is authoritative inside sim:fork (actions
    // run as they are produced) but possibly stale when earlier actions in
    // the script or batch are meant to fund the account — warn, don't block.
    const client = await module.getClient();
    // Advisory only: <token> may not expose balanceOf (e.g. an OFT wrapper),
    // so an unreadable balance skips the check instead of failing the command.
    const balance = await (token === zeroAddress
      ? client.getBalance({ address: owner })
      : client.readContract({
          address: token,
          abi: [balanceOfAbi],
          functionName: "balanceOf",
          args: [owner],
        })
    ).catch(() => undefined);
    // Symbol + human units for logs and errors; falls back to raw base
    // units + address when the token's metadata is unreadable.
    const fmt = await tokenAmountFormatter(module, token);
    if (balance !== undefined && balance < amountIn) {
      if (interpreters.simulation && !interpreters.batchContext?.hasActions) {
        throw new ErrorException(
          `account ${owner} holds ${fmt(balance)} on ${chainLabel(srcChainId)}, less than the ${fmt(amountIn)} being bridged`,
        );
      }
      report.warn(
        phrase(
          "account $owner holds $balance on $srcChain, less than the $amount being bridged; unless earlier actions fund it, the bridge will revert",
          {
            owner,
            balance: fmt(balance),
            srcChain: chainName(srcChainId),
            amount: fmt(amountIn),
          },
        ),
      );
    }

    const adapter = await resolveAdapter(module, opts.using?.toString(), {
      srcChainId,
      dstChainId,
      token,
    });

    if (waits && adapter.takesDays?.(srcChainId, dstChainId))
      throw new ErrorException(
        `a withdrawal from ${chainLabel(srcChainId)} takes days, too long to wait for: add --async true`,
      );

    const req = {
      srcChainId,
      dstChainId,
      token,
      amount: amountIn,
      from: owner,
      recipient,
    };

    if (interpreters.batchContext?.hasActions && adapter.kind === "api") {
      throw new ErrorException(
        `${adapter.name} quotes its fee at batch-build time and cannot observe earlier actions in the same ${interpreters.batchContext.name}; bridge outside the batch`,
      );
    }

    let quote: BridgeFeeQuote | undefined;
    // A plain batch still has to enforce the user's bound on the quote
    // used for calldata. A smart batch checks the live quote above.
    if (!interpreters.batchContext?.hasActions || maxFee !== undefined) {
      quote = await adapter.quote(module, req, report);
      if (maxFee !== undefined && quote.tokenFee > maxFee) {
        throw new ErrorException(
          `${adapter.name} charges ${fmt(quote.tokenFee)} but --max-fee is ${fmt(maxFee)}`,
        );
      }
    }

    const plan = await adapter.buildBridge(
      module,
      { ...req, quote },
      { interpreters, opts, report },
    );

    // An OFT adapter escrows the underlying ERC-20, so the plan may name a
    // different token to approve than the one being bridged.
    const approvals = await approvalsFor(
      module,
      {
        token: plan.approvalToken ?? token,
        owner,
        spender: plan.approvalTarget,
        amount: plan.approvalAmount ?? amountIn,
      },
      opts,
    );

    const format = await tokenAmountFormatter(module, token, { compact: true });
    const amountText = format(amountIn);
    const title = transferTitle(
      "Bridge",
      adapter,
      srcChainId,
      dstChainId,
      amountText,
    );
    const transfer = transferTask(module, title, {
      adapter,
      srcChainId,
      dstChainId,
      amount: amountText,
      format,
    });
    output("transfer", transfer);
    return report
      .task(title)
      .send("approve", approvals, { noun: "approval" })
      .send("send", plan.actions, { noun: "transfer" })
      .wait(adapter.stepsAfterSend(srcChainId, dstChainId), {
        ...transfer.reading(),
        simulated: () => phrase("Sent, on its way (simulated)"),
        of: transfer,
        holds: waits,
      });
  },
});
