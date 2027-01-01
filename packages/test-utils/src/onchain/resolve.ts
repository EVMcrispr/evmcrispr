import type { Operand } from "@evmcrispr/sdk/onchain";
import {
  type ResolveOperandOpts,
  resolveOperand,
} from "@evmcrispr/sdk/onchain/compiler";
import type { Address, PublicClient } from "viem";

export type ResolveOpts = Pick<ResolveOperandOpts, "from" | "decodeAs"> & {
  core: Address;
};

export async function resolveValue(
  client: PublicClient,
  operand: Operand,
  opts: ResolveOpts,
) {
  // Without a gas price Anvil can report zero for BASEFEE. Match the
  // transaction in which the assertion would run. Constants need no RPC.
  const gasPrice =
    operand.kind === "call"
      ? (await client.getBlock()).baseFeePerGas || undefined
      : undefined;
  return resolveOperand(client, operand, { ...opts, gasPrice });
}
