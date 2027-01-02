import type { BlockExpressionNode, TransactionAction } from "@evmcrispr/sdk";
import { defineCommand, phrase } from "@evmcrispr/sdk";
import type { Address } from "viem";

import type Eez from "..";
import {
  CROSS_CHAIN_OVERHEAD,
  type CrossChainCall,
  computeProxy,
  createProxyAction,
  estimateCallGas,
  interpretRemoteBlock,
  isDeployed,
  isProxyOn,
  onChain,
  remoteLabel,
  splitFarProxyCreations,
} from "../utils/eez";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "Cross-chain execution changes account and chain; it cannot run inside a single-account smart batch.",
  },
  name: "on",
  sendsTogether: true,
  description:
    "Run a block of commands on another EEZ chain synchronously from the current one. Every call the block produces goes out through the target's cross-chain proxy and executes on the other side atomically with this transaction; helpers, conditions and loops inside evaluate on that chain. Creates each missing proxy first and estimates the gas the composed calls need.",
  args: [
    {
      name: "chain",
      type: "chain",
      description: "EEZ chain the block runs on (`chiadoX`, or its chain id)",
    },
    {
      name: "block",
      type: "block",
      description:
        "Commands whose calls execute on that chain (`exec`, `if`, `loop`, other modules' commands)",
    },
  ],
  async run(module: Eez, { chain: chainArg, block }, { interpreters, report }) {
    const chain = String(chainArg);

    const {
      config,
      remote,
      targetChainId,
      rollupId,
      remoteSender,
      calls: blockCalls,
      remoteFrom,
    } = await interpretRemoteBlock(
      module,
      chain,
      block as BlockExpressionNode,
      interpreters,
      "eez:on",
    );

    // Proxies the block creates over there (a nested `eez:on`) are made
    // by plain transactions on that chain, ahead of the crossing.
    const { crossing: calls, direct } = splitFarProxyCreations(
      blockCalls,
      remote,
      config.chainId,
      !!interpreters.batchContext,
    );

    // Every distinct target gets its proxy resolved once; the ones nobody
    // created yet get a creation transaction ahead of the calls.
    const targets = new Set<Address>(calls.map((call) => call.to));
    const proxies = new Map<Address, Address>();
    const creates: TransactionAction[] = [];
    for (const target of targets) {
      const proxy = await computeProxy(module, config, target, rollupId);
      proxies.set(target, proxy);
      if (!(await isDeployed(module, proxy))) {
        creates.push(createProxyAction(config.registry, target, rollupId));
      }
    }

    const route = async (call: CrossChainCall): Promise<TransactionAction> => {
      const action: TransactionAction = {
        to: proxies.get(call.to)!,
        data: call.data,
        value: call.value,
        crossChain: true,
      };
      if (call.from) action.from = call.from;
      // An explicit --gas is the limit. Otherwise the gateway's quote sizes
      // the transaction when it is sent (it composes it, every hop
      // included), and this estimate is only what it is sent with when no
      // quote comes back.
      if (call.gas !== undefined) {
        action.gas = call.gas;
        return action;
      }
      // An inner `eez:on` (a nested block) already estimated its leg.
      const gas =
        call.fallbackGas ??
        (await estimateCallGas(
          module,
          config,
          rollupId,
          call.to,
          call.data ?? "0x",
          call.from ? remoteFrom.get(call.from)! : remoteSender,
          // A block collected for later (a timelock schedule, a Safe
          // proposal) runs against state that may not exist yet.
          { failOnRevert: !interpreters.batchContext },
        ));
      // A target that is itself a proxy over there (a nested `eez:on`,
      // or a hand-written call to one) goes one hop further; that leg
      // cannot be simulated, so price this chain's overhead on top.
      action.fallbackGas = (await isProxyOn(
        module,
        targetChainId,
        remote,
        call.to,
      ))
        ? gas + CROSS_CHAIN_OVERHEAD
        : gas;
      return action;
    };

    // All of them in one visit: they read the other chain.
    const routed: TransactionAction[] = [];
    if (calls.length > 0)
      await onChain(module, targetChainId, async () => {
        for (const call of calls) routed.push(await route(call));
      });
    const there = remoteLabel(config, rollupId);
    return report
      .task(
        calls.length === 1
          ? phrase("Call $contract on $chain", {
              contract: calls[0].to,
              chain: there,
            })
          : calls.length
            ? phrase("Make $count calls on $chain", {
                count: calls.length,
                chain: there,
              })
            : phrase("Create the cross-chain proxies for $chain", {
                chain: there,
              }),
      )
      .send("create a cross-chain proxy", [...direct, ...creates], {
        noun: "proxy creation",
      })
      .send(phrase("make the call on $chain", { chain: there }), routed, {
        noun: "call",
      });
  },
});
