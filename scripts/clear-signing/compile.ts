import { type AbiFunction, parseAbiItem, toFunctionSelector } from "viem";
import type {
  CallFormat,
  Descriptor,
  FieldFormat,
} from "../../packages/core/src/clear-signing/types";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Joins a file with one it includes: what `over` says comes first, and the
 *  fields of a function are matched by their path. */
export function merge(under: unknown, over: unknown): unknown {
  if (isObject(under) && isObject(over)) {
    const joined: Json = { ...under };
    for (const [key, value] of Object.entries(over))
      joined[key] = Object.hasOwn(under, key)
        ? merge(under[key], value)
        : value;
    return joined;
  }
  if (
    Array.isArray(under) &&
    Array.isArray(over) &&
    [...under, ...over].every((item) => isObject(item) && "path" in item)
  ) {
    const joined = new Map(under.map((item) => [item.path, item]));
    for (const item of over)
      joined.set(
        item.path,
        joined.has(item.path) ? merge(joined.get(item.path), item) : item,
      );
    return [...joined.values()];
  }
  return over;
}

/** Only what describing a call reads. */
const KEPT = [
  "path",
  "value",
  "label",
  "format",
  "params",
  "visible",
  "$ref",
  "fields",
  "iteration",
  "encryption",
] as const;

/** Says who may name an address and what it should be: we show addresses. */
const UNUSED_PARAMS = new Set(["types", "sources"]);

function field(written: FieldFormat): FieldFormat {
  const kept: Json = {};
  for (const key of KEPT)
    if (written[key] !== undefined) kept[key] = written[key];
  if (written.params) {
    const params = Object.entries(written.params).filter(
      ([name]) => !UNUSED_PARAMS.has(name),
    );
    if (params.length) kept.params = Object.fromEntries(params);
    else delete kept.params;
  }
  if (kept.visible === "always") delete kept.visible;
  if (written.fields) kept.fields = written.fields.map(field);
  return kept as FieldFormat;
}

/** A descriptor joined with what it includes, as the copy has it. Functions
 *  whose signature cannot be read, or that share a selector, are left out. */
export function compile(file: any): Descriptor {
  const formats: Record<string, CallFormat> = {};
  const shared = new Set<string>();
  for (const [signature, format] of Object.entries<any>(
    file.display?.formats ?? {},
  )) {
    let selector: string;
    try {
      selector = toFunctionSelector(
        parseAbiItem(`function ${signature}`) as AbiFunction,
      );
    } catch {
      continue;
    }
    if (Object.hasOwn(formats, selector)) shared.add(selector);
    formats[selector] = {
      signature,
      intent: format.intent,
      ...(format.interpolatedIntent
        ? { interpolatedIntent: format.interpolatedIntent }
        : {}),
      fields: (format.fields ?? []).map(field),
    };
  }
  for (const selector of shared) delete formats[selector];
  const { owner, constants, enums, maps } = file.metadata ?? {};
  const definitions = Object.entries<FieldFormat>(
    file.display?.definitions ?? {},
  ).map(([name, definition]) => [name, field(definition)]);
  return {
    metadata: JSON.parse(JSON.stringify({ owner, constants, enums, maps })),
    ...(definitions.length
      ? { definitions: Object.fromEntries(definitions) }
      : {}),
    formats,
  };
}
