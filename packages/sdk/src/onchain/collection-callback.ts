import { type AbiParameter, encodeAbiParameters } from "viem";
import { ErrorException } from "../errors";
import { type HelperFunctionNode, type Node, NodeType } from "../types";
import { encodeParams } from "../utils/encoders";
import { guardAbiInteger } from "./abi-guards";
import type { CollectionCallback } from "./collections";
import { compileTypedOperand, PRECOMPILED_OPERAND } from "./compile";
import type { ArgSpec } from "./construct";
import { convertible } from "./def-types";
import { compileDefCall, lookupOnchainDef } from "./defs";
import { compileDirectCollectionCallback } from "./direct-callback";
import { rawParam } from "./erc8211";
import { abiDescriptor } from "./expressions";
import { GraphBuilder } from "./graph";
import { ACCUMULATOR_MARKER, ELEMENT_MARKER } from "./lambda";
import { abiOf, kindOf, liveRead } from "./live";
import { isRuntimeValue } from "./smart-types";
import type { CompileCtx, Scalar } from "./types";

/** Parameters bind canonical whole values. Repeated references share one graph node. */
export async function compileCollectionCallback(
  ctx: CompileCtx,
  node: Node,
  inputs: readonly AbiParameter[],
  { wordTemplate = false } = {},
): Promise<{
  operand?: Scalar;
  callback: CollectionCallback;
  callbackSpec: ArgSpec;
  output: AbiParameter;
}> {
  if (node.type !== NodeType.HelperFunctionExpression)
    throw new ErrorException(
      "Generic collection callback must be a named definition",
    );
  const call = node as HelperFunctionNode,
    def = lookupOnchainDef(ctx, call);
  if (!def || def.argDefs.length !== inputs.length)
    throw new ErrorException(
      "Generic collection callback needs a named definition with matching parameter count",
    );
  if (call.args.length)
    throw new ErrorException(
      "Collection callbacks do not accept arguments at the reference site",
    );
  // Retain the compact direct-call path when no expression graph is required.
  const converts = inputs.some((type, i) => {
    const { abiType } = def.argDefs[i];
    return abiType && abiDescriptor(abiType) !== abiDescriptor(type);
  });
  if (!converts && def.bodyNode.type === NodeType.CallExpression) {
    const body = def.bodyNode as import("../types").CallExpressionNode;
    const names = def.argDefs.map((p) => `$${p.name}`);
    const seen = new Set<string>();
    const simple =
      !body.returnDestructure &&
      names.every(
        (name) => !JSON.stringify(body.target).includes(JSON.stringify(name)),
      ) &&
      body.target.type !== NodeType.CallExpression &&
      body.target.type !== NodeType.HelperFunctionExpression &&
      body.args.every((arg) => {
        if (
          arg.type === NodeType.VariableIdentifier &&
          names.includes((arg as { value: string }).value)
        ) {
          const key = (arg as { value: string }).value;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }
        const text = JSON.stringify(arg);
        return names.every((name) => !text.includes(JSON.stringify(name)));
      });
    if (simple && seen.size === names.length) {
      const direct = await compileDirectCollectionCallback(
        ctx,
        node,
        inputs,
        wordTemplate,
      );
      if (direct) return direct;
    }
  }
  const markers = new Map<string, { index: number; type: AbiParameter }>();
  const args = inputs.map((type, index) => {
    const annotation = def.argDefs[index].abiType;
    if (annotation && !convertible(type, annotation))
      throw new ErrorException(
        `Callback annotation for $${def.argDefs[index].name} does not match ${abiDescriptor(type)}`,
      );
    // Both representations use the same compiled operand, including any
    // build-time helper calls captured by the definition.
    const marker = wordTemplate
      ? inputs.length === 2 && index === 0
        ? ACCUMULATOR_MARKER
        : ELEMENT_MARKER
      : encodeAbiParameters(
          [{ type: "uint256" }],
          [
            BigInt(
              `0xfacefeed${"0".repeat(54)}${index.toString(16).padStart(2, "0")}`,
            ),
          ],
        );
    markers.set(marker, { index, type });
    const operand: Scalar = liveRead(rawParam(marker), type);
    if (type.type.endsWith("[]"))
      operand.collection = {
        element: { ...type, type: type.type.slice(0, -2) } as AbiParameter,
        transport: "abi",
      };
    return {
      type: NodeType.HelperFunctionExpression,
      name: "__graphParameter!",
      args: [],
      [PRECOMPILED_OPERAND]: operand,
    } as unknown as Node;
  });
  const operand = (await compileDefCall(
    ctx,
    def,
    { ...call, args: args as HelperFunctionNode["args"] },
    compileTypedOperand,
    compileTypedOperand,
  )) as Scalar;
  const output = def.returnAbiType ?? abiOf(operand);
  if (
    isRuntimeValue(operand) &&
    abiDescriptor(output) !== abiDescriptor(operand.abiType)
  )
    throw new ErrorException(
      "Callback return ABI annotation does not match the compiled result",
    );
  const graph = new GraphBuilder(ctx, markers);
  const result = graph.asType(
    graph.fragment(
      isRuntimeValue(operand)
        ? guardAbiInteger(ctx, operand.param, kindOf(operand), output.type)
        : rawParam(
            encodeParams(
              [output],
              [operand] as never,
              "collection callback result",
            ),
          ),
    ),
    output,
  );
  const callback = graph.callback(inputs, result);
  return {
    operand,
    callback,
    callbackSpec: { kind: "value", value: callback as never },
    output,
  };
}

/** Equality of canonical ABI values, including dynamic tuples and arrays. */
export function abiEqualityCallback(
  ctx: CompileCtx,
  type: AbiParameter,
): ArgSpec {
  const graph = new GraphBuilder(ctx);
  const hashes = [0, 1].map((i) => graph.abiHash(graph.parameter(type, i)));
  const result = graph.operation("eq", hashes, "bool");
  const callback = graph.callback([type, type], result);
  return { kind: "value", value: callback as never };
}
