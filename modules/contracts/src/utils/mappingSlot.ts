import { coerceArgType, ErrorException, NodeType } from "@evmcrispr/sdk";
import type { CompileCtx, Operand } from "@evmcrispr/sdk/onchain";
import {
  type BytesPart,
  compileOperand,
  concatParam,
  hashParamOf,
  isBangHelperNode,
} from "@evmcrispr/sdk/onchain";
import type { Hex } from "viem";
import { concat, keccak256, pad } from "viem";

type Nodes = Parameters<typeof compileOperand>[1];
type LiveKey = Extract<Operand, { kind: "call" }>;

/** The slot of a key, already encoded: keccak256(h(key) . base). */
export const mappingSlot = (key: Hex, base: Hex): Hex =>
  keccak256(concat([key, base]));

/** The on-chain face of a helper that gives such a slot: a known key is
 *  encoded now, and what a live one adds is read when the assertion runs. */
export async function compileMappingSlot(
  ctx: CompileCtx,
  helper: string,
  baseNode: Nodes | undefined,
  keyNode: Nodes | undefined,
  known: (key: unknown) => Hex,
  live: (key: LiveKey) => BytesPart,
): Promise<Operand> {
  const isLive = (node: Nodes) =>
    node.type === NodeType.CallExpression || isBangHelperNode(node);
  if (!baseNode || isLive(baseNode))
    throw new ErrorException(
      `@${helper}! base slot must be a constant — it names a position in a declared storage layout`,
    );
  if (!keyNode) throw new ErrorException(`@${helper}! expects a key`);
  const base = pad(
    String(
      coerceArgType(await ctx.interpreters.interpretNode(baseNode), "bytes32"),
    ) as Hex,
    { size: 32 },
  );
  if (!isLive(keyNode))
    return {
      kind: "const",
      cat: "Bytes32",
      value: mappingSlot(
        known(await ctx.interpreters.interpretNode(keyNode)),
        base,
      ),
    };
  const key = await compileOperand(ctx, keyNode);
  if (key.kind !== "call")
    throw new ErrorException(
      `@${helper}! could not compile the key — pass it as a plain constant`,
    );
  return {
    kind: "call",
    param: hashParamOf(ctx, concatParam(ctx, [live(key), base])),
    cat: "Bytes32",
  };
}
