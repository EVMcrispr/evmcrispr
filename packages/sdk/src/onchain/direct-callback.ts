import type { AbiFunction, AbiParameter, Hex } from "viem";
import { parseAbiItem, toFunctionSelector } from "viem";
import { ErrorException } from "../errors";
import type { CallExpressionNode, HelperFunctionNode, Node } from "../types";
import { NodeType } from "../types";
import { encodeParams } from "../utils/encoders";
import {
  type CollectionCallback,
  canonicalArgSpec,
  canonicalBytesParam,
  concatenateResolved,
  encodeArgumentsParam,
  encodeValuesParam,
} from "./collections";
import {
  checkCallArity,
  compileArgSpecs,
  formatParamType,
  formatReturnTuple,
  loadFunctionAbi,
} from "./compile";
import { type ArgSpec, wholeArguments } from "./construct";
import { definitionType } from "./def-types";
import { lookupOnchainDef, requireLiveParameters } from "./defs";
import { rawParam, toWord } from "./erc8211";
import { fixedArg } from "./reads";
import type { BytesPart } from "./recipes";
import type { CompileCtx } from "./types";

/** Generic callbacks substitute complete ABI argument slots, never byte windows. */
export async function compileDirectCollectionCallback(
  ctx: CompileCtx,
  node: Node,
  inputs: readonly AbiParameter[],
  wordTemplate: boolean,
): Promise<
  | {
      callback: CollectionCallback;
      callbackSpec: ArgSpec;
      output: AbiParameter;
    }
  | undefined
> {
  if (node.type !== NodeType.HelperFunctionExpression)
    throw new ErrorException(
      "Generic collection callback must be a named definition",
    );
  const def = lookupOnchainDef(ctx, node as HelperFunctionNode);
  if (
    !def ||
    def.bodyNode.type !== NodeType.CallExpression ||
    def.argDefs.length !== inputs.length
  )
    throw new ErrorException(
      "Generic collection callback needs a named definition containing one direct ABI call with matching parameter count",
    );
  requireLiveParameters((node as HelperFunctionNode).name, def.argDefs);
  const body = def.bodyNode as CallExpressionNode;
  if (body.returnDestructure)
    throw new ErrorException(
      "Generic collection callback requires a direct inline ABI call without a lens",
    );
  const target = await fixedArg(ctx, body.target, "callback target", "address");
  const fn =
    body.inputTypes && body.outputTypes
      ? (parseAbiItem(
          `function ${body.method}${body.inputTypes} view returns ${body.outputTypes}`,
        ) as AbiFunction)
      : await loadFunctionAbi(ctx.module, target, body.method);
  checkCallArity(body.method, fn, body.args);
  if (fn.outputs.length !== 1)
    throw new ErrorException(
      "Generic collection callback must return one ABI value (use a single tuple return for structs)",
    );
  for (let i = 0; i < inputs.length; i++) {
    const annotation = definitionType(def.argDefs[i], true);
    if (annotation === "number") {
      if (!/^u?int\d*$/.test(inputs[i].type))
        throw new ErrorException(`$${def.argDefs[i].name} must be a number`);
      continue;
    }
    if (
      annotation &&
      formatParamType(annotation) !== formatParamType(inputs[i])
    )
      throw new ErrorException(
        `Callback annotation for $${def.argDefs[i].name} does not match ${formatParamType(inputs[i])}`,
      );
  }
  const result = definitionType(
    { type: def.returnType, abiType: def.returnAbiType },
    true,
  );
  if (result === "number" && !/^u?int\d*$/.test(fn.outputs[0].type))
    throw new ErrorException("Callback result must be a number");
  if (
    result &&
    result !== "number" &&
    formatParamType(result) !== formatParamType(fn.outputs[0])
  )
    throw new ErrorException(
      "Callback return ABI annotation does not match its direct call return",
    );
  // Validate every ABI slot before selecting a representation. Captured
  // expressions are evaluated only by the compiler that will use them.
  const slots: number[] = [];
  for (let i = 0; i < fn.inputs.length; i++) {
    const arg = body.args[i];
    const variable =
      arg?.type === NodeType.VariableIdentifier
        ? (arg as { value: string }).value
        : undefined;
    const index = variable
      ? def.argDefs.findIndex((p) => `$${p.name}` === variable)
      : -1;
    if (index >= 0) {
      if (slots[index] !== undefined)
        throw new ErrorException(
          "Generic callbacks may use each parameter in one complete argument slot only",
        );
      if (formatParamType(fn.inputs[i]) !== formatParamType(inputs[index]))
        throw new ErrorException(
          `Callback parameter ${variable} must have ABI type ${formatParamType(inputs[index])}`,
        );
      slots[index] = i;
    }
  }
  if (inputs.some((_, i) => slots[i] === undefined))
    throw new ErrorException(
      "Generic callback must use each parameter in one whole argument slot",
    );
  // Narrow integers need the graph's range check. Word templates share
  // their compiled operand with the graph fallback.
  const integer = /^u?int(\d+)$/.exec(fn.outputs[0].type);
  if (integer && Number(integer[1]) !== 256) return undefined;
  if (
    wordTemplate &&
    /^(u?int256|address|bool|bytes32)$/.test(fn.outputs[0].type)
  )
    return undefined;
  const constants: Hex[] = [];
  const captures: BytesPart[] = [];
  let live = false;
  for (let i = 0; i < fn.inputs.length; i++) {
    if (slots.includes(i)) {
      constants.push("0x");
      captures.push("0x");
    } else {
      const spec = (
        await compileArgSpecs(
          ctx,
          [body.args[i]],
          { ...fn, inputs: [fn.inputs[i]] },
          "collection callback capture",
        )
      )[0];
      if (spec.kind === "value") {
        const encoded = encodeParams(
          [fn.inputs[i]],
          [spec.value] as never,
          "collection callback capture",
        );
        constants.push(encoded);
        captures.push(encoded);
      } else {
        live = true;
        constants.push("0x");
        captures.push(canonicalBytesParam(ctx, spec.param));
      }
    }
  }
  const callback: CollectionCallback = {
    target,
    expression: "0x",
    selector: toFunctionSelector(fn),
    arguments: formatReturnTuple(fn.inputs),
    constants,
    first: BigInt(slots[0]),
    second: BigInt(slots[1] ?? 0),
  };
  let callbackSpec: ArgSpec = { kind: "value", value: callback as never };
  if (live) {
    const tupleFn = parseAbiItem(
      "function callback(address target,bytes4 selector,string arguments,bytes[] constants,uint256 first,uint256 second,bytes expression)",
    ) as AbiFunction;
    // The struct is assembled canonically in-frame (a spliced layout
    // would leave the live envelope's offset word inside the tuple body,
    // which the callback validator rejects): its body from whole values,
    // prefixed by the offset word a dynamic tuple carries as a value.
    const body = encodeArgumentsParam(
      ctx,
      formatReturnTuple(tupleFn.inputs),
      wholeArguments(
        [
          { kind: "value", value: target },
          { kind: "value", value: callback.selector },
          { kind: "value", value: callback.arguments },
          canonicalArgSpec(
            ctx,
            { type: "bytes[]" },
            encodeValuesParam(ctx, captures),
          ),
          { kind: "value", value: callback.first as never },
          { kind: "value", value: callback.second as never },
          { kind: "value", value: "0x" },
        ],
        tupleFn.inputs,
        "collection callback",
      ),
    );
    const param = concatenateResolved(ctx, [rawParam(toWord(32n)), body]);
    callbackSpec = canonicalArgSpec(
      ctx,
      { type: "tuple", components: tupleFn.inputs },
      param,
    );
  }
  return { callback, callbackSpec, output: fn.outputs[0] };
}
