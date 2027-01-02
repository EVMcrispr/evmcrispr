/**
 * Typed array normalization shared by on-chain helpers. Literals, live
 * fixed/dynamic arrays, and nested helpers retain their ABI element types.
 * Word arrays keep their packed payload; validated generic pipelines can
 * pass canonical element encodings directly between collection operations.
 */
import type { AbiFunction, AbiParameter, Hex } from "viem";
import { concatHex, encodeAbiParameters, isAddress, isHex } from "viem";
import { ErrorException } from "../errors";
import type { CallExpressionNode, Node } from "../types";
import { NodeType } from "../types";
import { arrayDimension, arrayValues, tupleValues } from "../utils/abiShape";
import { INT256_MAX } from "../utils/checkedArithmetic";
import { asNum, categoryOf } from "../utils/compare";
import { encodeParams } from "../utils/encoders";
import { Num } from "../utils/Num";
import { isPositionalArray, isTagged, tupleNames } from "../utils/value";
import { COLLECTIONS_ABI } from "./collection-abi";
import {
  compileCallValue,
  constBigInt,
  constOperand,
  lensedDataOperand,
  opReadParam,
} from "./compile";
import { compileOnchainHelper, isBangHelperNode } from "./dispatch";
import type { InputParam } from "./erc8211";
import { toWord } from "./erc8211";
import { GraphBuilder, graphParam } from "./graph";
import { mergeSegments, wordPiece } from "./layout";
import { kindOf, liveArray } from "./live";
import { OP_SELECTORS, opSelector, REDUCE, REDUCE_CMP } from "./operators";
import { arrayWordsParam } from "./recipes";
import { isRuntimeValue, type Live } from "./smart-types";
import type { CompileCtx, Scalar } from "./types";

const WORD_ELEMENT = /^(u?int\d*|address|bool|bytes32)$/;

export interface CallArrayArg {
  param: InputParam;
  outputs: readonly AbiParameter[];
  path?: number[];
  terminal?: AbiParameter;
}

/** Validate a {@link CallArrayArg} selects a dynamic array of single-word
 *  elements and resolve the nav path to it (default [0]). */
export function wordArrayPath(
  arg: CallArrayArg,
  helper: string,
): { path: number[]; elemType: string } {
  if (arg.path === undefined && arg.outputs.length !== 1) {
    throw new ErrorException(
      `@${helper} needs a single array return value; select one with a lens`,
    );
  }
  const t = arg.path ? arg.terminal?.type : arg.outputs[0]?.type;
  if (!t || !/\[\]$/.test(t)) {
    const hint =
      t === "string" || t === "bytes"
        ? " — string/bytes values have their own str./bytes. faces"
        : "";
    throw new ErrorException(
      `@${helper} needs an array of single-word elements, got ${t ?? "none"}${hint}`,
    );
  }
  const elemType = t.slice(0, -2);
  if (!WORD_ELEMENT.test(elemType)) {
    throw new ErrorException(
      `@${helper} works on arrays of single-word elements; ${t} elements do not fit a fold word`,
    );
  }
  return { path: arg.path ?? [0], elemType };
}

/** The array's word payload as live bytes: the (possibly lensed) envelope
 *  re-framed through `arrayWordsParam` with its element count read via a
 *  LEN-sentinel nav. */
export function wordsPayload(
  ctx: CompileCtx,
  arg: CallArrayArg,
  _path: readonly number[],
): InputParam {
  return arrayWordsParam(
    ctx,
    lensedDataOperand(ctx, arg),
    (arg.terminal ?? arg.outputs[0]).type.slice(0, -2),
  );
}

/**
 * Compile a word-array ARGUMENT of an on-chain array face: either a `::`
 * call (or chain) returning an array of single-word elements, or a
 * nested on-chain array face (`@map!`, `@sort!`, …) whose bytes result is
 * already a words payload — the faces compose by nesting.
 */
export async function wordsArg(
  ctx: CompileCtx,
  node: Node | undefined,
  helper: string,
): Promise<{
  payload: InputParam;
  elemType: string;
  lanes?: readonly AbiParameter[];
  /** Set when the payload is a word map of another payload. */
  mapOf?: Live["mapOf"];
}> {
  if (node && isBangHelperNode(node)) {
    const o: Scalar = await compileOnchainHelper(ctx, node);
    if (!isRuntimeValue(o) || kindOf(o) !== "Bytes") {
      throw new ErrorException(
        `@${helper} nested argument must be an on-chain array face resolving a words payload (e.g. @map!, @sort!)`,
      );
    }
    if (!o.collection)
      return singleWords(typedArrayFromOperand(ctx, o, helper), helper);
    if (
      o.collection.lanes &&
      !["keys!", "values!", "unzip!", "lookup!"].includes(helper)
    )
      throw new ErrorException(
        `@${helper} requires scalar elements; this collection contains typed pairs`,
      );
    const elemType = o.collection.element.type;
    if (!WORD_ELEMENT.test(elemType))
      throw new ErrorException(
        `@${helper} needs single-word elements, got ${elemType}`,
      );
    if (o.collection.transport === "words")
      return {
        payload: o.param,
        elemType,
        lanes: o.collection.lanes,
        mapOf: o.mapOf,
      };
    return { payload: arrayWordsParam(ctx, o.param, elemType), elemType };
  }
  return singleWords(await typedArrayArg(ctx, node, helper), helper);
}

function singleWords(array: TypedArrayArg, helper: string) {
  if (!array.words)
    throw new ErrorException(
      `@${helper} needs single-word elements, got ${formatParamType(array.element)}`,
    );
  return { payload: array.words, elemType: array.element.type };
}

/** Interpret a build-time constant array literal into its packed word
 *  payload (one 32-byte word per element). */
export async function constWordsPayload(
  ctx: CompileCtx,
  node: Node,
  helper: string,
): Promise<Hex> {
  const value = await ctx.interpreters.interpretNode(node);
  if (!isPositionalArray(value)) {
    throw new ErrorException(
      `@${helper} constant parts must be array literals, got ${typeof value}`,
    );
  }
  let payload = "0x" as string;
  for (const element of value) {
    const o = constOperand(element);
    if (isRuntimeValue(o)) {
      throw new ErrorException(
        `@${helper} constant parts must contain build-time words`,
      );
    }
    payload += toWord(constBigInt(o)).slice(2);
  }
  return payload as Hex;
}

/** A canonical typed array, shared by generic collection producers/consumers. */
export interface TypedArrayArg {
  param: InputParam;
  element: AbiParameter;
  words?: InputParam;
}

const arrayOf = (element: AbiParameter) =>
  ({ ...element, type: `${element.type}[]` }) as AbiParameter;

const mapCallbackType = (
  COLLECTIONS_ABI.find((fn) => fn.name === "mapValues") as AbiFunction
).inputs[3];

/** Rebuild only rows whose encoding needs to change. A callback runs
 * once per row, regardless of whether its length was known at build time. */
function normalizeRows(
  graph: GraphBuilder,
  ref: number,
  element: AbiParameter,
  peer: AbiParameter,
): { ref: number; type: AbiParameter } {
  const shape = (p: AbiParameter) => p.type.match(/\[.*/)?.[0];
  const unchanged = { ref, type: arrayOf(element) };
  if (shape(element) === shape(peer)) return unchanged;

  const row = new GraphBuilder(graph.ctx);
  const a = arrayDimension(element);
  const b = arrayDimension(peer);
  let result: { ref: number; type: AbiParameter };
  if (a && b) {
    const value = row.parameter(element, 0);
    const dynamic = a.length
      ? dynamicRow(row, value, a.element, a.length)
      : value;
    result = normalizeRows(row, dynamic, a.element, b.element);
    if (result.ref === value) return unchanged;
  } else {
    // At different depths any present pair differs, but two empty lists
    // still match. Tag each present element to distinguish [] from "".
    const type = { type: "uint256" };
    result = { ref: row.literal(type, a ? 1n : 0n), type };
  }
  const input = graph.literal({ type: "string" }, formatParamType(element));
  const output = graph.literal(
    { type: "string" },
    formatParamType(result.type),
  );
  const values = graph.collection("unpackArray", [input, graph.wrap(ref)]);
  const mapped = graph.collection("mapValues", [
    input,
    output,
    values,
    graph.literal(mapCallbackType, row.callback([element], result.ref)),
  ]);
  const type = arrayOf(result.type);
  return {
    ref: graph.asType(graph.collection("packArray", [output, mapped]), type),
    type,
  };
}

/** Validate every element and keep just the declared array, even if the
 * contract returned more data. Fixed outer lengths are normalized first. */
export function checkedArray(
  ctx: CompileCtx,
  { param, element }: TypedArrayArg,
) {
  const type = `${formatParamType(element)}[]`;
  return staticCallParam(ctx.core, encodeNav(param, `(${type})`, [0n]));
}

/** Share one validated word array between the length check and the hash.
 * The expected words may revert, so resolve them only if the lengths match. */
export function liveWordListEqualityParam(
  ctx: CompileCtx,
  checked: InputParam,
  type: AbiParameter,
  words: (bigint | InputParam)[],
): InputParam {
  const count = BigInt(words.length);
  const bytes = 64n + 32n * count;
  // hash(bytes) takes the entire ABI array, including its offset and count.
  const segments = mergeSegments(
    [32n, bytes, 32n, count, ...words].map(wordPiece),
  );
  const expected = opReadParam(ctx, OP_SELECTORS.hash, segments);
  const graph = new GraphBuilder(ctx);
  const array = graph.resolve(checked, formatParamType(type));
  const fits = graph.operation("eq", [
    graph.operation("byteLen", [graph.wrap(array)]),
    graph.literal({ type: "uint256" }, bytes),
  ]);
  const same = graph.operation("eq", [
    graph.abiHash(array),
    graph.resolve(expected, "uint256"),
  ]);
  return graphParam(ctx, graph, graph.select("bool", fits, same, fits));
}

/** Equal encodings imply equal values for matching types and for integers
 * of different widths. The exception is a negative signed word compared
 * with a uint256 whose sign bit is set. */
export function arrayEqualityParam(
  ctx: CompileCtx,
  a: TypedArrayArg,
  b: TypedArrayArg,
): InputParam {
  const left = formatParamType(a.element);
  const right = formatParamType(b.element);
  const l = left.replace(/(?:\[\d*\])+$/, "");
  const r = right.replace(/(?:\[\d*\])+$/, "");
  const integers = /^u?int\d*$/.test(l) && /^u?int\d*$/.test(r);
  if (l !== r && !integers)
    throw new ErrorException(
      `cannot compare array element types ${left} and ${right}`,
    );

  const graph = new GraphBuilder(ctx);
  const x = normalizeRows(
    graph,
    graph.resolve(checkedArray(ctx, a), `${left}[]`),
    a.element,
    b.element,
  ).ref;
  const y = normalizeRows(
    graph,
    graph.resolve(checkedArray(ctx, b), `${right}[]`),
    b.element,
    a.element,
  ).ref;
  const same = graph.operation("eq", [graph.abiHash(x), graph.abiHash(y)]);
  if (!integers || l.startsWith("u") === r.startsWith("u"))
    return graphParam(ctx, graph, same);
  const unsignedLeft = l.startsWith("u");
  if (!/^uint(256)?$/.test(unsignedLeft ? l : r))
    return graphParam(ctx, graph, same);

  // Lengths and offsets also fit int256, so this check works directly
  // over nested integer arrays. The graph shares the read with the hash.
  const identity = concatHex([opSelector("bitOr"), toWord(0n), toWord(0n)]);
  const fits = graph.collection("reduceWords", [
    graph.wrap(unsignedLeft ? x : y),
    graph.literal({ type: "address" }, ctx.operators),
    graph.literal({ type: "bytes" }, identity),
    graph.literal({ type: "uint256[]" }, [4n]),
    graph.literal({ type: "uint8" }, REDUCE.All),
    graph.literal({ type: "uint8" }, REDUCE_CMP.LE),
    graph.literal({ type: "bytes32" }, toWord(INT256_MAX)),
  ]);
  // A different digest already rules out equality.
  return graphParam(ctx, graph, graph.select("bool", same, fits, same));
}

// A shortcut is tied to the exact canonical array operand, not merely its
// element metadata. Replacing or constraining that operand must keep the
// normal pack/unpack path so the shortcut cannot bypass a guard. The encoded
// call data is immutable; comparing its fields also catches in-place changes.
const validatedValues = new WeakMap<
  InputParam,
  {
    values: InputParam;
    type: string;
    paramType: InputParam["paramType"];
    fetcherType: InputParam["fetcherType"];
    paramData: Hex;
  }
>();

function copyParam(param: InputParam): InputParam {
  return { ...param, constraints: param.constraints.map((c) => ({ ...c })) };
}
export async function typedArrayArg(
  ctx: CompileCtx,
  node: Node | undefined,
  helper: string,
): Promise<TypedArrayArg> {
  if (node && isBangHelperNode(node)) {
    return typedArrayFromOperand(
      ctx,
      await compileOnchainHelper(ctx, node),
      helper,
    );
  }
  if (!node) throw new ErrorException(`@${helper} expects an array`);
  if (node.type !== NodeType.CallExpression) {
    const value = await ctx.interpreters.interpretNode(node);
    if (!isPositionalArray(value))
      throw new ErrorException(`@${helper} expects an array`);
    return literalArrayArg(value, constantElement(value), helper);
  }
  const { param, terminal } = await compileCallValue(
    ctx,
    node as CallExpressionNode,
  );
  return typedArrayFromValue(ctx, param, terminal, helper);
}

/** Normalize an already compiled collection without compiling its source again. */
export function typedArrayFromOperand(
  ctx: CompileCtx,
  operand: Scalar,
  helper: string,
): TypedArrayArg {
  // A selected fixed row has its exact ABI type and no dynamic collection
  // envelope. Normalize it just as we would the same row from a direct call.
  if (
    isRuntimeValue(operand) &&
    !operand.collection &&
    arrayDimension(operand.abiType)
  )
    return typedArrayFromValue(ctx, operand.param, operand.abiType, helper);
  if (!isRuntimeValue(operand) || !operand.collection)
    throw new ErrorException(`@${helper} needs a typed collection result`);
  let { element } = operand.collection;
  const { transport, lanes } = operand.collection;
  if (lanes) element = { type: "tuple", components: lanes };
  if (transport === "abi") return { param: operand.param, element };
  // The byte length and the words must come from the same read. A pair
  // takes two words but counts as one element in the resulting ABI array.
  const graph = new GraphBuilder(ctx);
  const payload = graph.resolve(operand.param, "bytes");
  const count = graph.operation("div", [
    graph.operation("byteLen", [payload]),
    graph.literal({ type: "uint256" }, 32n * BigInt(lanes?.length ?? 1)),
  ]);
  const param = graphParam(
    ctx,
    graph,
    arrayFromPayload(graph, element, count, payload),
  );
  return { param, element, ...(!lanes ? { words: operand.param } : {}) };
}

/** Prefix the element encoding with its ABI offset and count, then
 * validate the entire result, including the last element. */
function arrayFromPayload(
  graph: GraphBuilder,
  element: AbiParameter,
  count: number,
  payload: number,
) {
  const encoded = graph.operation("concat", [
    graph.array("bytes", [
      graph.literal({ type: "bytes" }, toWord(32n)),
      graph.wrap(count),
      payload,
    ]),
    graph.literal({ type: "bytes" }, "0x"),
  ]);
  return graph.asType(encoded, arrayOf(element));
}

/** A fixed row already has the right element offsets. Replace its
 * optional head with the offset and count of a dynamic array. */
function dynamicRow(
  graph: GraphBuilder,
  value: number,
  element: AbiParameter,
  length: string,
) {
  const wrapped = graph.wrap(value);
  const tail = isDynamicParam(element)
    ? graph.operation("sliceRange", [
        wrapped,
        graph.literal({ type: "int256" }, 32n),
        graph.literal({ type: "int256" }, INT256_MAX),
      ])
    : wrapped;
  const count = graph.literal({ type: "uint256" }, BigInt(length));
  return arrayFromPayload(graph, element, count, tail);
}

/** Normalize a canonical fixed/dynamic array returned by a compiled call. */
export function typedArrayFromValue(
  ctx: CompileCtx,
  param: InputParam,
  terminal: AbiParameter,
  helper: string,
): TypedArrayArg {
  const array = arrayDimension(terminal);
  if (!array) {
    const hint =
      terminal.type === "string" || terminal.type === "bytes"
        ? " — string/bytes values have their own str./bytes. faces"
        : "";
    throw new ErrorException(
      `@${helper} needs an array, got ${terminal.type}${hint}`,
    );
  }
  const { element, length } = array;
  let normalized = param;
  if (length) {
    // A fixed array of dynamic values starts with an offset. Follow and
    // validate it before stripping the canonical one-word head.
    const dynamic = isDynamicParam(element);
    const value = dynamic
      ? staticCallParam(
          ctx.core,
          encodeNav(param, `(${formatParamType(terminal)})`, [0n]),
        )
      : param;
    const graph = new GraphBuilder(ctx);
    const ref = graph.resolve(value, formatParamType(terminal));
    normalized = graphParam(
      ctx,
      graph,
      dynamicRow(graph, ref, element, length),
    );
  }
  return {
    param: normalized,
    element,
    ...(WORD_ELEMENT.test(element.type)
      ? { words: arrayWordsParam(ctx, normalized, element.type) }
      : {}),
  };
}

/** Infer a homogeneous literal's ABI type; empty arrays default to uint256[]. */
export function constantAbiType(value: unknown): AbiParameter {
  if (isTagged(value))
    return {
      type:
        value.kind === "Text"
          ? "string"
          : value.kind === "Address"
            ? "address"
            : "bytes",
    };
  if (
    value instanceof Num ||
    typeof value === "bigint" ||
    typeof value === "number"
  ) {
    const n = Num(value);
    if (!n.isInteger())
      throw new ErrorException(
        "On-chain integer collections require whole values",
      );
    return { type: n.signed ? "int256" : "uint256" };
  }
  if (typeof value === "boolean") return { type: "bool" };
  if (typeof value === "string")
    return {
      type: isAddress(value, { strict: false })
        ? "address"
        : isHex(value)
          ? "bytes"
          : "string",
    };
  if (Array.isArray(value)) {
    const fields = tupleNames(value);
    if (fields)
      return {
        type: "tuple",
        components: fields.map((name, i) => ({
          ...constantAbiType(value[i]),
          name,
        })),
      };
    const element = constantElement(value);
    return { ...element, type: `${element.type}[]` } as AbiParameter;
  }
  if (value && typeof value === "object")
    return {
      type: "tuple",
      components: Object.entries(value).map(([name, v]) => ({
        ...constantAbiType(v),
        name,
      })),
    };
  throw new ErrorException(
    "Cannot infer a concrete ABI type for this array element",
  );
}

function constantElement(values: unknown[]): AbiParameter {
  if (values.length === 0) return { type: "uint256" };
  // Infer nested arrays together so empty rows and mixed-sign rows use the
  // same element type as their nonempty siblings.
  if (values.every(isPositionalArray)) {
    const element = constantElement(values.flat());
    return { ...element, type: `${element.type}[]` } as AbiParameter;
  }
  const types = values.map(constantAbiType);
  if (types.every((t) => /^u?int256$/.test(t.type)))
    return {
      type: types.some((t) => t.type === "int256") ? "int256" : "uint256",
    };
  const first = types[0];
  if (types.some((t) => formatParamType(t) !== formatParamType(first)))
    throw new ErrorException(
      "Array elements must have one ABI-compatible type",
    );
  return first;
}
// A literal spliced into a live array inherits its type. Check its leaves
// before the contract encoder can coerce text or truncate a fraction.
function collectionValue(type: AbiParameter, value: unknown): unknown {
  const row = arrayValues(type, value);
  if (row) return row.items.map((v) => collectionValue(row.element, v));
  if (type.type === "tuple" && "components" in type)
    return tupleValues(type.components, value).map((v, i) =>
      collectionValue(type.components[i], v),
    );
  if (/^u?int\d*$/.test(type.type)) {
    const n = asNum(value);
    if (!n?.isInteger())
      throw new ErrorException(
        "On-chain integer collections require whole values",
      );
    return n.toBigInt();
  }
  const cat = categoryOf(value);
  if (type.type === "address" && cat === "Address")
    return String(value).toLowerCase();
  if (
    (type.type === "string" && cat === "String") ||
    (type.type === "bool" && cat === "Bool") ||
    (/^bytes\d*$/.test(type.type) && (cat === "Bytes" || cat === "Bytes32"))
  )
    return value;
  throw new ErrorException("Array elements must have one ABI-compatible type");
}

function literalArrayArg(
  items: unknown[],
  element: AbiParameter,
  helper: string,
): TypedArrayArg {
  const value = items.map((v) => collectionValue(element, v));
  return {
    element,
    param: rawParam(
      encodeParams(
        [{ ...element, type: `${element.type}[]` }],
        [value] as never,
        helper,
      ),
    ),
    ...(WORD_ELEMENT.test(element.type)
      ? {
          words: rawParam(
            encodeAbiParameters(
              [{ type: "bytes" }],
              [
                `0x${value.map((v) => encodeParams([element], [v] as never, helper).slice(2)).join("")}`,
              ],
            ),
          ),
        }
      : {}),
  };
}

/** Resolve each part once; literal parts inherit a live part's element type. */
export async function typedArrayParts(
  ctx: CompileCtx,
  nodes: readonly Node[],
  helper: string,
): Promise<TypedArrayArg[]> {
  const parts = await evaluateAll(
    ctx.interpreters,
    nodes,
    async (node): Promise<{ array?: TypedArrayArg; value?: unknown[] }> => {
      if (node.type === NodeType.CallExpression || isBangHelperNode(node))
        return { array: await typedArrayArg(ctx, node, helper) };
      const value = await ctx.interpreters.interpretNode(node);
      if (!isPositionalArray(value))
        throw new ErrorException(`@${helper} expects array parts`);
      return { value };
    },
  );
  const element =
    parts.find((p) => p.array)?.array?.element ??
    constantElement(parts.flatMap((p) => p.value ?? []));
  return parts.map(
    (p) => p.array ?? literalArrayArg(p.value!, element, helper),
  );
}

/** Concatenate homogeneous typed arrays, retaining the word path when possible. */
export function concatArrayOperand(
  ctx: CompileCtx,
  arrays: readonly TypedArrayArg[],
  helper: string,
): Scalar {
  const element = arrays[0]?.element ?? { type: "uint256" };
  const type = formatParamType(element);
  if (arrays.some((a) => formatParamType(a.element) !== type))
    throw new ErrorException(
      `@${helper} requires matching array element types`,
    );
  if (arrays.every((a) => a.words))
    return liveArray(
      concatParam(
        ctx,
        arrays.map((a) => ({ param: a.words!, aligned: true })),
      ),
      { element, transport: "words" },
    );
  const nested = unwrapBytesParam(
    ctx,
    collectionReadParam(ctx, "packArray", [
      { kind: "value", value: "bytes[]" },
      canonicalArgSpec(
        ctx,
        { type: "bytes[]" },
        encodeValuesParam(
          ctx,
          arrays.map((a) => canonicalBytesParam(ctx, arrayValuesParam(ctx, a))),
        ),
      ),
    ]),
  );
  return packedArrayOperand(
    ctx,
    collectionReadParam(ctx, "flattenValues", [
      { kind: "value", value: type },
      canonicalArgSpec(ctx, { type: "bytes[][]" }, nested),
    ]),
    element,
    { validated: true },
  );
}

function validatedArrayValues(array: TypedArrayArg): InputParam | undefined {
  const view = validatedValues.get(array.param);
  if (
    view &&
    array.param.constraints.length === 0 &&
    view.paramType === array.param.paramType &&
    view.fetcherType === array.param.fetcherType &&
    view.paramData === array.param.paramData &&
    view.type === formatParamType(array.element)
  )
    return copyParam(view.values);
}

/** Count a collection without packing a validated values view just to read its length. */
export function arrayLengthParam(
  ctx: CompileCtx,
  array: TypedArrayArg,
): InputParam {
  const values = validatedArrayValues(array);
  return staticCallParam(
    ctx.core,
    encodeNav(
      values ?? array.param,
      values ? "(bytes[])" : `(${formatParamType(array.element)}[])`,
      [0n, -(1n << 255n)],
    ),
  );
}

export function arrayValuesParam(
  ctx: CompileCtx,
  array: TypedArrayArg,
): InputParam {
  const values = validatedArrayValues(array);
  if (values) return values;
  return collectionReadParam(ctx, "unpackArray", [
    { kind: "value", value: formatParamType(array.element) },
    canonicalArgSpec(
      ctx,
      { type: "bytes" },
      canonicalBytesParam(ctx, array.param),
    ),
  ]);
}
/** Materialize canonical ABI at the boundary. Set validated only if the values
 * producer validates every returned element against the supplied ABI type;
 * downstream collection consumers may then omit the intermediate pack/unpack. */
export function packedArrayOperand(
  ctx: CompileCtx,
  values: InputParam,
  element: AbiParameter,
  options: { validated?: boolean } = {},
): Scalar {
  const packed = collectionReadParam(ctx, "packArray", [
    { kind: "value", value: formatParamType(element) },
    canonicalArgSpec(ctx, { type: "bytes[]" }, values),
  ]);
  const param = unwrapBytesParam(ctx, packed);
  // Opt in only when the producer validates EVERY returned element as this
  // type (e.g. Collections mapValues/filterValues). Arbitrary bytes[] still
  // need packArray's validation even if a downstream consumer exits early.
  if (options.validated)
    validatedValues.set(param, {
      values: copyParam(values),
      type: formatParamType(element),
      paramType: param.paramType,
      fetcherType: param.fetcherType,
      paramData: param.paramData,
    });
  return liveArray(param, { element, transport: "abi" });
}

import { evaluateAll } from "../utils/evaluateAll";
import {
  canonicalArgSpec,
  canonicalBytesParam,
  collectionReadParam,
  encodeValuesParam,
  unwrapBytesParam,
} from "./collections";
import { formatParamType } from "./compile";
import { isDynamicParam } from "./construct";
import { encodeNav } from "./core";
import { rawParam, staticCallParam } from "./erc8211";
import { concatParam } from "./recipes";
