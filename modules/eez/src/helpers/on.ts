import {
  chainLabel,
  dataOf,
  defineHelper,
  ErrorException,
  type Node,
} from "@evmcrispr/sdk";
import {
  CORE_ADDRESS,
  compileOperand,
  encodeResolve,
  isRuntimeValue,
  liveRead,
  markCrossChain,
  type Scalar,
  staticCallParam,
} from "@evmcrispr/sdk/onchain";
import type Eez from "..";
import {
  computeProxy,
  eezChainId,
  eezConfig,
  isDeployed,
  onChain,
  resolveRollup,
} from "../utils/eez";

export default defineHelper({
  name: "on",
  batchable: false,
  switchesChain: true,
  description:
    "Evaluate an expression as if the script were on another chain, and return its value: helpers, `::` calls, variables and arithmetic resolve against that chain (reads only).",
  compileDescription:
    "Reads the other chain through the proxy of its Assertions core, so the assertion runs as a transaction; one hop only; forks need `sim:fork --using anvil`.",
  returnType: "any",
  args: [
    {
      name: "chain",
      type: "chain",
      description:
        "Chain to evaluate on (`chiadoX`, a viem name or a chain id)",
    },
    {
      name: "expression",
      type: "any",
      lazy: true,
      description:
        "Expression evaluated as if the script had switched to that chain",
    },
  ],
  async run(module: Eez, { chain: chainArg, expression }, { interpreters }) {
    const chain = String(chainArg);

    const node = expression as Node | undefined;
    if (!node) {
      throw new ErrorException(
        "@eez:on expects a chain and an expression, e.g. @eez:on(699169 @balance(ETH @me))",
      );
    }
    const target = eezChainId(chain);
    const current = await module.getChainId();
    if (target === current)
      return dataOf(await interpreters.interpretNode(node));

    return dataOf(
      await onChain(module, target, () => interpreters.interpretNode(node)),
    );
  },
  compile: async (ctx, node) => {
    const [chainNode, exprNode] = node.args;
    if (!chainNode || !exprNode) {
      throw new ErrorException(
        "@eez:on! expects a chain and an expression, e.g. @eez:on!(chiadoX @balance!(ETH @me))",
      );
    }
    const module = ctx.module as Eez;
    const target = eezChainId(await ctx.interpreters.interpretNode(chainNode));
    const current = await module.getChainId();
    if (target === current) return compileOperand(ctx, exprNode);

    // The read goes out through this chain's proxy of the core over there;
    // core and operators sit at the same canonical addresses on every
    // chain, so the compiled calldata needs no translation.
    const config = await eezConfig(module);
    const rollupId = resolveRollup(config, target);
    const proxy = await computeProxy(module, config, CORE_ADDRESS, rollupId);
    if (!(await isDeployed(module, proxy))) {
      throw new ErrorException(
        `the proxy on ${chainLabel(current)} of the Assertions core on ${chainLabel(target)} has not been created yet — run \`eez:deploy-proxy ${CORE_ADDRESS} --chain ${target}\` first`,
      );
    }

    const inner: Scalar = await onChain(module, target, () =>
      compileOperand(ctx, exprNode),
    );
    if (!isRuntimeValue(inner)) return inner;

    // `resolve(param)` on the far core raw-returns the resolved bytes, and
    // a STATICCALL to the proxy returns them inline: the same bytes the
    // inner operand would have produced, so the ABI and packed layout carry over.
    // Composed only inside a transaction, which crosses chains: its
    // gateway prices it.
    if (ctx.hints) ctx.hints.transact = true;
    markCrossChain(ctx);
    return liveRead(
      staticCallParam(proxy, encodeResolve(inner.param)),
      inner.abiType,
      { scale: inner.scale, collection: inner.collection },
    );
  },
});
