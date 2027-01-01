import type { BlockExpressionNode } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  Num,
  resolveChainId,
} from "@evmcrispr/sdk";
import type Sim from "..";
import { scopeOptions } from "../lib/options";
import { openScope } from "../lib/session";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "fork",
  description: "Fork the blockchain and execute commands in a simulation.",
  batchable: false,
  args: [
    {
      name: "block",
      type: "block",
      description: "Commands to execute in the fork",
    },
  ],
  opts: [
    {
      name: "block-number",
      type: "number",
      description: "Block number to fork from",
    },
    {
      name: "as",
      type: "address",
      description:
        "Account the block is run by: `@me` inside the fork, impersonated for every transaction that names no other sender. Defaults to the connected account.",
    },
    {
      name: "on",
      type: "chain",
      description:
        "Chain to fork (name or id), and the chain --block-number is a block of. Defaults to the current chain.",
    },
    {
      name: "from",
      type: "address",
      description: "Deprecated: use --as.",
      deprecated: "Write `sim:fork --as <address>` instead.",
    },
    {
      name: "auth-token",
      type: "string",
      description: "RPC provider authentication token",
    },
    {
      name: "using",
      type: "simulation-mode",
      description:
        "Simulation backend (anvil, hardhat, tenderly, tenderly-multichain, ethereumjs, revm, rpc: the chain's own node, through eth_simulateV1)",
    },
  ],
  async run(module: Sim, { block }, { opts, interpreters, report }) {
    const { interpretNode } = interpreters;
    const blockExpressionNode = block as BlockExpressionNode;

    const pin = opts["block-number"];
    let blockNumber: number | undefined;
    if (pin !== undefined) {
      const n = Num(pin);
      blockNumber = Number(n.toBigInt());
      if (
        !n.isInteger() ||
        !Number.isSafeInteger(blockNumber) ||
        blockNumber < 0
      )
        throw new ErrorException(
          "--block-number must be a non-negative safe integer",
        );
    }
    if (opts.as?.value && opts.from?.value) {
      throw new ErrorException(
        "--as and --from name the same thing: keep --as (--from is deprecated)",
      );
    }
    const from = opts.as?.value ?? opts.from?.value;
    const scope = await openScope(module, {
      ...scopeOptions(
        opts.using?.toString(),
        opts["auth-token"]?.value as string | undefined,
      ),
      chainId: opts.on === undefined ? undefined : resolveChainId(opts.on),
      blockNumber,
      from,
      body: blockExpressionNode.body,
      report,
    });
    try {
      await interpretNode(blockExpressionNode, {
        actionCallback: scope.execute,
        simulation: true,
      });
    } catch (error) {
      await scope.close({ error });
      throw error;
    }
    await scope.close();
  },
});
