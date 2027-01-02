import { ErrorException } from "../errors";
import {
  hasRuntimeValue,
  isRuntimeValue,
  type Live,
} from "../onchain/smart-types";
import {
  type BlockExpressionNode,
  type DestructureSlot,
  type Node,
  NodeType,
} from "../types";
import { SPECIAL_ARG_TYPES } from "./argAlignment";
import { Num } from "./Num";
import {
  type ArgDef,
  type ArgType,
  buildRuntimeResolver,
  type CustomArgTypes,
  coerceArgType,
  isBuiltinType,
  isRecordValue,
  type OptDef,
  validateArgType,
  wholeArg,
} from "./schema";
import { type TaskReference, taskOf } from "./taskReference";
import {
  type Address,
  type Bytes,
  bytes,
  type Data,
  dataOf,
  isPositionalArray,
  isTagged,
  type Text,
  text,
  toValue,
  type Value,
} from "./value";

type Kinds = {
  address: Address;
  bytes: Bytes;
  bytes32: Bytes;
  string: Text;
  number: Num;
  bool: boolean;
  record: [Data, Data][];
  array: Data[];
};
type Member<T> = T extends readonly string[] ? T[number] : T;
type Scalar<T> = T extends keyof Kinds ? Kinds[T] : Data;
export type Result<T> =
  | Scalar<Member<T>>
  | ("any" extends Member<T> ? undefined : never);

type Syntax<H extends boolean> = {
  block: BlockExpressionNode;
  expression: Node;
  variable: string;
  helper: H extends true ? (...args: Data[]) => Promise<Data> : string;
  command: string;
  keyword: string;
  "write-abi": string;
  "read-abi": string;
  task: TaskReference;
};

// A single string field asks for the spelling. A union keeps whichever
// of the accepted input kinds the caller actually supplied.
type Input<
  T,
  H extends boolean,
  Union extends boolean,
> = T extends keyof Syntax<H>
  ? Syntax<H>[T]
  : T extends "number"
    ? Num | Text
    : T extends "string"
      ? Union extends true
        ? Text | Address | Bytes | Num
        : Text
      : T extends "bytes"
        ? Union extends true
          ? Bytes | Address
          : Bytes
        : Scalar<T>;

type Field<
  D extends ArgDef,
  H extends boolean,
  T = Member<D["type"]>,
> = D extends { pattern: true }
  ? string | DestructureSlot[]
  : D extends { lazy: true }
    ? Node
    : D extends { runtime: true }
      ? "any" extends T
        ? Value
        :
            | Input<T, H, D["type"] extends string ? false : true>
            | Live<Scalar<T>>
            | ("array" extends T ? Value[] : never)
      : Input<T, H, D["type"] extends string ? false : true>;

type Given<D extends ArgDef, H extends boolean> = D extends { rest: true }
  ? Field<D, H>[]
  : D extends { optional: true } | { namedOnly: true }
    ? Field<D, H> | undefined
    : Field<D, H>;

export type Arguments<A extends ArgDef[], H extends boolean = false> = {
  [D in A[number] as D["name"]]: Given<D, H>;
};
export type Options<O extends OptDef[]> = {
  [D in O[number] as D["name"]]?: D["type"] extends "variable"
    ? string
    : Field<D, false>;
};

/** Validate evaluated alternatives only. A live item never exempts the
 * rest of a variadic field from its own checks. */
export function validateFields(
  defs: ArgDef[],
  args: Record<string, unknown>,
  types: CustomArgTypes,
  face: "command" | "helper",
  syntax = new Set<string>(),
) {
  for (const [index, def] of defs.entries()) {
    const raw = args[def.name];
    const label = def.optional ? `[${def.name}]` : `<${def.name}>`;
    if (raw === undefined) {
      if (!def.optional && !def.namedOnly && !def.rest)
        throw new ErrorException(`${label} is required`);
      continue;
    }
    if (def.lazy || syntax.has(def.name)) continue;
    const alternatives = Array.isArray(def.type)
      ? def.type.filter((t) => !SPECIAL_ARG_TYPES.has(t))
      : def.type;
    const resolve = def.rest && buildRuntimeResolver(defs, index);
    const check = (item: unknown, i: number) => {
      if (typeof item === "function" || (def.runtime && hasRuntimeValue(item)))
        return item;
      const type = resolve ? resolve(args, i) : alternatives;
      const converted = coerceArgType(item, type);
      const value =
        face === "command" && !resolve
          ? wholeArg(converted, def, label)
          : converted;
      // Signature hints report both lists and tuples as "array". The ABI
      // encoder checks the exact shape and orders named tuple fields.
      if (resolve && type === "array" && Array.isArray(value)) return value;
      if (type !== "any")
        validateArgType(resolve ? `${label}[${i}]` : label, value, type, types);
      return value;
    };
    args[def.name] =
      def.rest && Array.isArray(raw) ? raw.map(check) : check(raw, 0);
  }
}

export function prepareFields(defs: ArgDef[], args: Record<string, unknown>) {
  for (const def of defs) {
    const raw = args[def.name];
    args[def.name] =
      def.rest && Array.isArray(raw)
        ? raw.map((v) => argument(def, v))
        : argument(def, raw);
  }
}

function acceptsLive(type: string, value: unknown): boolean {
  if (type === "any" || !isBuiltinType(type)) return true;
  if (!isRuntimeValue(value)) return type === "array" && Array.isArray(value);
  const abi = value.abiType.type;
  switch (type) {
    case "number":
      return /^u?int[0-9]*$/.test(abi);
    case "array":
      return abi.endsWith("]");
    case "bytes":
      return /^bytes[0-9]*$/.test(abi);
    default:
      return abi === type;
  }
}

/** Convert evaluated leaves only. Names, blocks, expressions and callbacks
 * are syntax and go to the author exactly as the dispatcher extracted them. */
export function argument(def: ArgDef, raw: unknown): unknown {
  if (raw === undefined || def.lazy || typeof raw === "function") return raw;
  const type = def.type;
  if (
    typeof type === "string" &&
    [
      "variable",
      "helper",
      "command",
      "keyword",
      "expression",
      "block",
      "write-abi",
      "read-abi",
    ].includes(type)
  )
    return raw;
  if (Array.isArray(type)) {
    if (
      type.includes("expression") ||
      (type.includes("command") && typeof raw === "string") ||
      (type.includes("block") &&
        raw &&
        typeof raw === "object" &&
        "type" in raw &&
        raw.type === NodeType.BlockExpression)
    )
      return raw;
  }
  if (def.runtime && hasRuntimeValue(raw)) {
    const alternatives = Array.isArray(type) ? type : [type];
    if (!alternatives.some((t) => acceptsLive(t, raw))) {
      const actual = isRuntimeValue(raw) ? raw.abiType.type : "collection";
      throw new ErrorException(
        `<${def.name}> must be ${alternatives.join(" or ")}, got runtime ${actual}`,
      );
    }
    return toValue(raw);
  }
  if (type === "task") return taskOf(raw);
  if (type === "string") return text(String(raw));
  if (type === "bytes" || type === "bytes32") return bytes(String(raw));
  return dataOf(raw);
}

function isData(value: unknown): value is Data {
  return (
    isTagged(value) ||
    typeof value === "boolean" ||
    value instanceof Num ||
    (Array.isArray(value) && value.every(isData))
  );
}

/** A helper result is checked without the input conversions allowed at call sites. */
export function checkResult(
  name: string,
  type: ArgType | undefined,
  value: Data | undefined,
  types?: CustomArgTypes,
) {
  const alternatives = Array.isArray(type) ? type : [type];
  if (value === undefined && alternatives.includes("any")) return;
  if (!isData(value))
    throw new ErrorException(
      `@${name} must return ${type ?? "EVML data"}, got ${String(value)}`,
    );
  const match = (t: string) => {
    switch (t) {
      case "any":
        return true;
      case "number":
        return value instanceof Num;
      case "bool":
        return typeof value === "boolean";
      case "array":
        return isPositionalArray(value);
      case "record":
        return isRecordValue(value);
      case "address":
        return isTagged(value) && value.kind === "Address";
      case "bytes32":
        return (
          isTagged(value) && value.kind === "Bytes" && value.value.length === 66
        );
      case "bytes":
        return isTagged(value) && value.kind === "Bytes";
      case "string":
        return isTagged(value) && value.kind === "Text";
      default:
        if (!types?.[t]) return false;
        try {
          types[t].validate?.(`@${name} return value`, value);
          return true;
        } catch {
          return false;
        }
    }
  };
  if (type && !(Array.isArray(type) ? type : [type]).some(match)) {
    if (type !== "number" && type !== "bool")
      validateArgType(`@${name} return value`, value, type);
    throw new ErrorException(`@${name} must return a ${type}, got ${value}`);
  }
}
