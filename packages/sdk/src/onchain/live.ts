import type { AbiParameter, Hex } from "viem";
import { ErrorException } from "../errors";
import { categoryOf } from "../utils/compare";
import { Num } from "../utils/Num";
import type {
  Bool,
  Bytes,
  Data,
  Address as DataAddress,
  Text,
} from "../utils/value";
import type { InputParam } from "./erc8211";
import { isRuntimeValue, type Live } from "./smart-types";
import type { CompileCtx, OperatorKind, ReadHints, Scalar } from "./types";

/** Select the operator overload from the ABI. Fixed bytes occupy a
 * single word. Tuples and arrays use the payload operations. */
export function abiKind(type: string) {
  if (/^uint\d*$/.test(type)) return "Uint" as const;
  if (/^int\d*$/.test(type)) return "Int" as const;
  if (type === "bool") return "Bool" as const;
  if (type === "address") return "Address" as const;
  if (type === "string") return "String" as const;
  if (/^bytes\d+$/.test(type)) return "Bytes32" as const;
  if (type === "bytes" || type === "tuple" || type.endsWith("]"))
    return "Bytes" as const;
  throw new ErrorException(
    `unsupported return type "${type}" for an assertion`,
  );
}

/** ABI declaration at an operation boundary. Live widths are never inferred from data. */
export function abiOf(value: Scalar): AbiParameter {
  if (isRuntimeValue(value)) return value.abiType;
  if (value instanceof Num)
    return { type: value.signed ? "int256" : "uint256" };
  if (typeof value === "boolean") return { type: "bool" };
  if (value.kind === "Text") return { type: "string" };
  if (value.kind === "Address") return { type: "address" };
  return { type: value.value.length === 66 ? "bytes32" : "bytes" };
}

/** Branches must first agree on kind, sign, layout and scale. Different
 * integer widths share a full word so the fallback cannot be truncated. */
export function branchAbi(a: Scalar, b: Scalar): AbiParameter {
  const first = abiOf(a);
  if (first.type !== abiOf(b).type) {
    if (kindOf(a) === "Uint") return { type: "uint256" };
    if (kindOf(a) === "Int") return { type: "int256" };
    if (kindOf(a) === "Bytes32")
      throw new ErrorException("branches must have the same byte width");
  }
  return first;
}

export function kindOf(value: Scalar): OperatorKind {
  return isRuntimeValue(value)
    ? abiKind(value.abiType.type)
    : categoryOf(value)!;
}

// Literal declarations narrow the result. A dynamic ABI stays heterogeneous.
type AbiData<T extends string> =
  T extends `${infer Item}[${string}]${infer Tail}`
    ? AbiData<`${Item}${Tail}`>[]
    : T extends "tuple"
      ? Data[]
      : T extends "bool"
        ? Bool
        : T extends "address"
          ? DataAddress
          : T extends "string"
            ? Text
            : T extends `bytes${string}`
              ? Bytes
              : T extends `int${string}` | `uint${string}`
                ? Num
                : Data;

function preventCoercion(): never {
  throw new ErrorException(
    "runtime values cannot be coerced at build time; use an on-chain helper (!) in a runtime-capable field",
  );
}

/** Direct reads retain the declared ABI, including widths and tuple fields. */
export function liveRead<const A extends AbiParameter | string>(
  param: InputParam,
  type: A,
  hints?: ReadHints,
): Live<
  AbiData<A extends string ? A : A extends AbiParameter ? A["type"] : never>
>;
export function liveRead(
  param: InputParam,
  type: AbiParameter | string,
  hints?: ReadHints,
): Live {
  const abiType = typeof type === "string" ? { type } : type;
  abiKind(abiType.type);
  return {
    ...hints,
    kind: "runtime-value",
    param,
    abiType,
    batchId: null,
    [Symbol.toPrimitive]: preventCoercion,
  } as unknown as Live;
}

export function liveArray(
  param: InputParam,
  collection: NonNullable<ReadHints["collection"]>,
  hints?: ReadHints,
) {
  const element = collection.lanes
    ? ({ type: "tuple", components: collection.lanes } as const)
    : collection.element;
  return liveRead(
    param,
    { ...element, type: `${element.type}[]` } as AbiParameter,
    { ...hints, collection },
  );
}

/** Reject foreign captures before an operator can turn them into a new read. */
export function checkedScalar(ctx: CompileCtx, value: Scalar): Scalar {
  if (isRuntimeValue(value) && value.batchId !== null)
    checkBatch(value, ctx.interpreters.batchContext?.smartState?.plan.salt);
  return value;
}

export function checkBatch(value: Live, salt: Hex | undefined) {
  if (value.batchId === null || value.batchId !== salt)
    throw new ErrorException(
      "runtime value belongs to a different smart batch",
    );
}

export function scopeLive<T extends Data>(
  value: Live<T>,
  batchId: Hex | null,
): Live<T> {
  if (value.batchId === batchId) return value;
  if (value.batchId !== null)
    throw new ErrorException(
      "runtime value belongs to a different smart batch",
    );
  return { ...value, batchId };
}

export function runtimeValue<const A extends AbiParameter>(
  param: InputParam,
  type: A,
  batchId: Hex | null,
): Live<AbiData<A["type"]>>;
export function runtimeValue(
  param: InputParam,
  type: AbiParameter,
  batchId: Hex | null,
): Live {
  return scopeLive(liveRead(param, type), batchId);
}
