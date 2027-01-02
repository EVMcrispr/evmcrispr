import type { HelperFunctionNode } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import { parseScript } from "./script";

/** The helper written in a title; undefined when it cannot be read. */
export function titleHelper(written: string): HelperFunctionNode | undefined {
  const { ast, errors } = parseScript(`print ${written}`);
  const [node, ...more] = ast.body[0]?.args ?? [];
  return !errors.length &&
    ast.body.length === 1 &&
    !more.length &&
    node?.type === NodeType.HelperFunctionExpression
    ? (node as HelperFunctionNode)
    : undefined;
}
