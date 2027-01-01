/**
 * A value written once for both faces of a helper: `@name` works it out when
 * the script is built, `@name!` compiles it for when the assertion runs.
 *
 * It is made of a few operations: reads, arithmetic, a comparison, a choice and
 * a fallback. What an author does around them (look up a market,
 * check that a token is listed) is ordinary code that runs while the script is
 * built. A helper that needs more than this, such as a loop, writes its
 * `compile` by hand.
 *
 * Both faces go through the same functions, which calculate where the operands
 * are known and compile where one is not, so a sum cannot mean two things.
 */
import type { Abi, AbiFunction, AbiParameter, Address, Hex } from "viem";
import { encodeAbiParameters, getAbiItem } from "viem";
import { ErrorException, isChainFailure } from "../errors";
import type { Module } from "../Module";
import type { HelperFunction, Node } from "../types";
import { abiNumber, abiValue } from "../utils/abiNumbers";
import type { Arguments } from "../utils/authoring";
import { checkedRange } from "../utils/checkedArithmetic";
import { valueEq } from "../utils/compare";
import { defineHelper, type HelperConfigShared } from "../utils/defineHelper";
import { encodeCalldata } from "../utils/encoders";
import { chainLabel } from "../utils/format";
import { Num } from "../utils/Num";
import type { ArgDef } from "../utils/schema";
import {
  type Data,
  dataOf,
  isTagged,
  type LiteralInput,
  unwrap,
} from "../utils/value";
import { ask } from "./ask";
import {
  arithCombine,
  branchCompatible,
  cmpCombine,
  compileOperand,
  constBigInt,
  constOperand,
  coreCall,
  materializeWord,
  operandNode,
  opReadParam,
  scaleOf,
  signedAlike,
} from "./compile";
import { encodeCond, encodeOrElse } from "./core";
import {
  constraint,
  type InputParam,
  rawParam,
  staticCallParam,
  toWord,
} from "./erc8211";
import { branchAbi, kindOf, liveRead } from "./live";
import {
  checkedWordParam,
  firstWordOf,
  firstWordParam,
  uncheckedWord,
} from "./narrow-words";
import { OP_SELECTORS } from "./operators";
import {
  checkRecipeArgs,
  knownArgument,
  type RecipeArg,
  type Resolvers,
  resolverFor,
} from "./read-helper";
import { callReadOperand, isLiveArg, type ReadTarget } from "./reads";
import { isRuntimeValue } from "./smart-types";
import type { CompileCtx, Fixed, Scalar } from "./types";
import { constrainWord } from "./word-constraints";

type ArithOpName = Parameters<typeof arithCombine>[1];
type Known = Fixed;

/** What a value may be written with: another one, or something the module
 *  knows already. */
export type ExpressionInput = Expression | LiteralInput;

interface Read {
  kind: "read";
  target: ExpressionInput;
  abi: Abi;
  fn: AbiFunction;
  args: readonly ExpressionInput[];
  /** The type of the value it is. */
  type: string;
  word?: number;
  decimals?: number;
}

interface PlainOnly {
  kind: "plainOnly";
  inputs: readonly ExpressionInput[];
  compute: (...inputs: any[]) => LiteralInput | Promise<LiteralInput>;
  refusal?: string;
}

/** Worked out in TypeScript from what the others come to, when a step of a
 *  task needs it. */
interface Computed {
  kind: "computed";
  inputs: readonly ExpressionInput[];
  compute: (...inputs: any[]) => unknown;
}

/** What a step of a task kept of a value. */
interface Captured {
  kind: "captured";
  of: ExpressionInput;
}

type ExpressionNode =
  | Computed
  | Captured
  | { kind: "known"; value: Data }
  | { kind: "live"; operand: Scalar }
  | Read
  | { kind: "arith"; op: ArithOpName; a: ExpressionInput; b: ExpressionInput }
  | {
      kind: "mulDiv";
      a: ExpressionInput;
      b: ExpressionInput;
      c: ExpressionInput;
    }
  | {
      kind: "compare";
      op: "Gt" | "Eq" | "Ne";
      a: ExpressionInput;
      b: ExpressionInput;
    }
  | {
      kind: "orStop";
      a: ExpressionInput;
      holds: ExpressionInput;
      message: string;
      onchain: "allow" | "revert";
    }
  | {
      kind: "when";
      condition: ExpressionInput;
      a: ExpressionInput;
      b: ExpressionInput;
    }
  | { kind: "orElse"; a: ExpressionInput; b: ExpressionInput }
  | PlainOnly;

/** A value that may be known only when the assertion runs. It says nothing of
 *  itself to the code that handles it, which is the same on both faces. */
export class Expression {
  constructor(readonly expression: ExpressionNode) {}
}

/** A value of a task's step, which is a `T` once it is known: also what no
 *  expression can be, such as a list of objects. */
export interface StepValue<T> extends Expression {
  /** Of the types only. */
  readonly is?: T;
}

const make = (expression: ExpressionNode): Expression =>
  new Expression(expression);
const wrap = (input: ExpressionInput): Expression =>
  input instanceof Expression
    ? input
    : make({ kind: "known", value: dataOf(input) });

/** Whether a value is known already, and is this one. One that is live is not
 *  known to be anything. */
export const knownToBe = (
  value: ExpressionInput,
  other: LiteralInput,
): boolean => {
  const { expression } = wrap(value);
  return expression.kind === "known" && valueEq(expression.value, other);
};

export interface ReadOptions {
  /** Which value of the answer it is, when there are several, by its name in
   *  the abi or its place. The fields of a struct count as values. */
  word?: string | number;
  /** How many decimals the contract keeps the number with. */
  decimals?: number;
}

/** What a function of a contract answers. The contract and the arguments may
 *  be live. */
export function read(
  target: ExpressionInput,
  abi: Abi,
  name: string,
  args: readonly ExpressionInput[] = [],
  { word: which, decimals }: ReadOptions = {},
): Expression {
  const fn = getAbiItem({ abi, name }) as AbiFunction | undefined;
  if (!fn) throw new ErrorException(`the abi has no function ${name}`);
  if (fn.inputs.length !== args.length)
    throw new ErrorException(`${name} takes ${fn.inputs.length} argument(s)`);
  if (which === undefined) {
    const [output, ...others] = fn.outputs;
    if (!output || others.length > 0)
      throw new ErrorException(`which of the values of ${name} is not clear`);
    const { type } = output;
    return make({ kind: "read", target, abi, fn, args, type, decimals });
  }
  const words = wordsOf(fn.outputs);
  const places = words.flatMap((w, i) =>
    which === i || which === w.name ? [i] : [],
  );
  if (places.length !== 1)
    throw new ErrorException(`which of the values of ${name} is not clear`);
  const [word] = places;
  const { type } = words[word];
  return make({ kind: "read", target, abi, fn, args, type, word, decimals });
}

const ONE_WORD = /^(u?int\d*|address|bool|bytes\d+)$/;

/** The words an answer is made of, those of its structs included. */
const wordsOf = (params: readonly AbiParameter[]): AbiParameter[] =>
  params.flatMap((param) => {
    if ("components" in param && param.type === "tuple")
      return wordsOf(param.components);
    if (ONE_WORD.test(param.type)) return [param];
    throw new ErrorException(`a ${param.type} is not one word`);
  });

/** The values of a decoded answer, in the order of {@link wordsOf}. */
const flat = (
  params: readonly AbiParameter[],
  values: readonly unknown[],
): unknown[] =>
  params.flatMap((param, i) => {
    if (!("components" in param)) return [values[i]];
    const value = values[i] as unknown[] & Record<string, unknown>;
    return flat(
      param.components,
      Array.isArray(value)
        ? value
        : param.components.map((c) => value[c.name as string]),
    );
  });

const arith =
  (op: ArithOpName) =>
  (a: ExpressionInput, b: ExpressionInput): Expression =>
    make({ kind: "arith", op, a, b });

/** `a + b`. A number with decimals takes one without. */
export const add = arith("Add");
export const sub = arith("Sub");
/** `a / b`, rounded down in the decimals of `a`. */
export const div = arith("Div");
/** `a` to the power of a whole number, in the decimals of `a`. */
export const pow = arith("Exp");

/** `a * b / c` rounded down, whose product may be larger than a word. */
export const mulDiv = (
  a: ExpressionInput,
  b: ExpressionInput,
  c: ExpressionInput,
): Expression => make({ kind: "mulDiv", a, b, c });

/** Whether `a` is greater than `b`. */
export const gt = (a: ExpressionInput, b: ExpressionInput): Expression =>
  make({ kind: "compare", op: "Gt", a, b });

/** Whether `a` and `b` are the same. */
export const eq = (a: ExpressionInput, b: ExpressionInput): Expression =>
  make({ kind: "compare", op: "Eq", a, b });

/** Whether `a` and `b` are not the same. */
export const ne = (a: ExpressionInput, b: ExpressionInput): Expression =>
  make({ kind: "compare", op: "Ne", a, b });

/** `a` if the condition holds and `b` if not. The other one is not read. */
export const when = (
  condition: ExpressionInput,
  a: ExpressionInput,
  b: ExpressionInput,
): Expression => make({ kind: "when", condition, a, b });

/** `a`, or `b` when the chain refuses `a`. A network that does not answer is
 *  an error, and never `b`. */
export const orElse = (a: Expression, b: ExpressionInput): Expression =>
  make({ kind: "orElse", a, b });

/** `a`, where the plain face stops with `message` unless the condition holds.
 *  If a missing value already reads as zero, the live face can use that
 *  result directly. Pass "revert" when the condition must hold on-chain too. */
export const orStop = (
  a: ExpressionInput,
  holds: ExpressionInput,
  message: string,
  onchain: "allow" | "revert" = "allow",
): Expression => make({ kind: "orStop", a, holds, message, onchain });

/**
 * A value that only the plain face has, worked out in TypeScript from what the
 * others came to. The on-chain face stops with `refusal`; without one, it can
 * only be what an `orElse` falls back to, and the on-chain face has no
 * fallback there.
 */
export const plainOnly = (
  inputs: readonly ExpressionInput[],
  compute: PlainOnly["compute"],
  refusal?: string,
): Expression => make({ kind: "plainOnly", inputs, compute, refusal });

/** See `Task.compute`. */
export const computed = <T>(
  inputs: readonly ExpressionInput[],
  compute: (...inputs: any[]) => T | Promise<T>,
): StepValue<T> => make({ kind: "computed", inputs, compute });

/** See `Task.capture`. */
export const captured = <T>(of: ExpressionInput): StepValue<T> =>
  make({ kind: "captured", of });

/** What a value is made from. */
function inputsOf(value: Expression): readonly ExpressionInput[] {
  const e = value.expression;
  switch (e.kind) {
    case "known":
    case "live":
    case "captured":
      return [];
    case "read":
      return [e.target, ...e.args];
    case "computed":
    case "plainOnly":
      return e.inputs;
    case "arith":
    case "compare":
    case "orElse":
      return [e.a, e.b];
    case "mulDiv":
      return [e.a, e.b, e.c];
    case "orStop":
      return [e.a, e.holds];
    case "when":
      return [e.condition, e.a, e.b];
  }
}

/** Refuses what can be told to be wrong before anything is done: an argument
 *  that its function does not take, a value of an on-chain call, and what
 *  `available` refuses of those a step captured. */
export function checkStepValue(
  input: ExpressionInput,
  available: (captured: Expression) => void,
): void {
  if (!(input instanceof Expression)) return;
  const e = input.expression;
  if (e.kind === "live")
    throw new ErrorException("a live value has no plain form");
  if (e.kind === "captured") available(input);
  if (e.kind === "read")
    for (const [i, arg] of e.args.entries()) {
      const { expression } = wrap(arg);
      if (expression.kind !== "known") continue;
      const given = { ...e.fn, inputs: [e.fn.inputs[i]] };
      try {
        encodeCalldata(given, [expression.value]);
      } catch (err) {
        throw new ErrorException(
          `${e.fn.name} does not take that: ${(err as Error).message}`,
        );
      }
    }
  for (const inner of inputsOf(input)) checkStepValue(inner, available);
}

/** Works out the values of a task's step, each once until `changed` says that
 *  the chain is another. */
export function stepValues(module: Module) {
  const kept = new Map<Expression, Promise<unknown>>();
  let raw = new Map<Expression, Promise<unknown>>();
  const face: Face = {
    ...plainFace(module),
    async step(value) {
      return constOperand(await plain(value));
    },
  };
  let lower = lowering(face);

  const once = (value: Expression, run: () => Promise<unknown>) => {
    let result = raw.get(value);
    if (!result) {
      result = run();
      raw.set(value, result);
    }
    return result;
  };
  async function plain(input: ExpressionInput): Promise<unknown> {
    const value = wrap(input);
    const e = value.expression;
    if (e.kind === "captured") {
      const result = kept.get(value);
      if (!result) throw new ErrorException("the value was not captured yet");
      return result;
    }
    if (e.kind === "computed")
      return once(value, async () =>
        e.compute(...(await Promise.all(e.inputs.map(plain)))),
      );
    return unwrap(known(await lower(value)));
  }
  return {
    plain,
    /** Keeps what it is now. */
    async capture(value: Expression): Promise<void> {
      const e = value.expression;
      if (e.kind !== "captured") throw new Error("not a captured value");
      const result = await plain(e.of);
      kept.set(value, Promise.resolve(result));
    },
    changed(): void {
      raw = new Map();
      lower = lowering(face);
    },
  };
}

/** Each value of an expression, worked out once however often it is used. */
type Lower = (input: ExpressionInput) => Promise<Scalar>;

/** What the two faces do differently. */
interface Face {
  /** Only the on-chain face compiles, and meets an operand that is not known. */
  ctx?: CompileCtx;
  read(read: Read, lower: Lower): Promise<Scalar>;
  orElse(a: Expression, b: Expression, lower: Lower): Promise<Scalar>;
  plainOnly(value: PlainOnly, lower: Lower): Promise<Scalar>;
  /** A value of a task, which only a step of it has. */
  step?(value: Expression): Promise<Scalar>;
}

function lowering(face: Face): Lower {
  const done = new Map<Expression, Promise<Scalar>>();
  const ctx = face.ctx as CompileCtx;
  const lower: Lower = (input) => {
    const value = wrap(input);
    let result = done.get(value);
    if (!result) {
      result = operand(value);
      done.set(value, result);
    }
    return result;
  };
  const both = (a: ExpressionInput, b: ExpressionInput) =>
    Promise.all([lower(a), lower(b)]);

  async function operand(value: Expression): Promise<Scalar> {
    const e = value.expression;
    switch (e.kind) {
      case "known":
        return constOperand(e.value);
      case "live":
        return e.operand;
      case "read":
        return face.read(e, lower);
      case "arith":
        return calculated(ctx, e.op, await both(e.a, e.b));
      case "compare":
        return cmpCombine(ctx, e.op, ...(await both(e.a, e.b)));
      case "orStop": {
        if (face.ctx && e.onchain === "allow") return lower(e.a);
        const condition = await lower(e.holds);
        if (kindOf(condition) !== "Bool")
          throw new ErrorException("a condition must be a boolean");
        if (!isRuntimeValue(condition)) {
          if (!condition) throw new ErrorException(e.message);
          return lower(e.a);
        }
        const check = constrainWord(ctx, condition.param, constraint("Eq", 1n));
        const value = await lower(e.a);
        return chosen(ctx, [value, value], (yes) =>
          encodeCond(check, yes, rawParam(toWord(0n))),
        );
      }
      case "mulDiv":
        return mulDivOf(
          ctx,
          await Promise.all([lower(e.a), lower(e.b), lower(e.c)]),
        );
      case "when": {
        const condition = await lower(e.condition);
        if (kindOf(condition) !== "Bool")
          throw new ErrorException("a condition must be a boolean");
        if (!isRuntimeValue(condition)) return lower(condition ? e.a : e.b);
        const [a, b] = alike(...(await both(e.a, e.b)));
        const encode = (x: InputParam, y: InputParam) =>
          encodeCond(condition.param, x, y);
        return (
          chosenAddress(ctx, [a, b], encode) ?? chosen(ctx, [a, b], encode)
        );
      }
      case "orElse":
        return face.orElse(wrap(e.a), wrap(e.b), lower);
      case "plainOnly":
        return face.plainOnly(e, lower);
      case "computed":
      case "captured":
        if (!face.step)
          throw new ErrorException("a value of a task is for its steps only");
        return face.step(value);
    }
  }
  return lower;
}

/** `arithCombine` calculates without a limit where both are known; a contract
 *  has 256 bits, and an overflow reverts. */
function calculated(
  ctx: CompileCtx,
  op: ArithOpName,
  [a, b]: [Scalar, Scalar],
): Scalar {
  const result = arithCombine(ctx, op, a, b);
  if (isRuntimeValue(result)) return result;
  const signed = kindOf(a) === "Int" || kindOf(b) === "Int";
  checkedRange(constBigInt(result), signed);
  return result;
}

function mulDivOf(ctx: CompileCtx, operands: Scalar[]): Scalar {
  if (operands.some((o) => scaleOf(o) || kindOf(o) !== "Uint"))
    throw new ErrorException("mulDiv takes whole numbers without a sign");
  if (operands.every((o) => !isRuntimeValue(o))) {
    const [a, b, c] = operands.map((o) => constBigInt(o as Known));
    if (c === 0n) throw new ErrorException("division by zero");
    return constOperand(checkedRange((a * b) / c, false));
  }
  const words = operands.map((o) => materializeWord(ctx, o));
  return liveRead(
    opReadParam(ctx, OP_SELECTORS.mulDiv, [...words, rawParam(toWord(0n))]),
    "uint256",
  );
}

/** Two values of which one is chosen on-chain: whoever reads the word has to
 *  read it the same way whichever it is. */
function alike(first: Scalar, second: Scalar): [Scalar, Scalar] {
  const [a, b] = signedAlike(first, second);
  if (
    !branchCompatible(kindOf(a), kindOf(b)) ||
    (kindOf(a) !== kindOf(b) && [a, b].some((o) => kindOf(o) === "Int")) ||
    scaleOf(a) !== scaleOf(b)
  )
    throw new ErrorException(
      `the two values are not of one kind (${kindOf(a)} and ${kindOf(b)})`,
    );
  return [a, b];
}

/** The word one of two operands holds, chosen by the core. It passes on what
 *  it is given, so it is cut to one word, once, where one may hold more. */
function chosen(
  ctx: CompileCtx,
  operands: [Scalar, Scalar],
  encode: (a: InputParam, b: InputParam) => Hex,
): Scalar {
  // A constant text branch must match the live string's ABI envelope.
  const words = operands.map((o) =>
    isTagged(o) && o.kind === "Text"
      ? rawParam(encodeAbiParameters([{ type: "string" }], [o.value]))
      : materializeWord(ctx, o),
  );
  const [a, b] = words.map(firstWordOf);
  const type = branchAbi(...operands);
  const scale = scaleOf(operands[0]);
  const data = encode(a, b);
  const operand: Scalar =
    a === words[0] && b === words[1]
      ? liveRead(staticCallParam(ctx.core, data), type)
      : coreCall(ctx, data, type);
  return scale ? { ...operand, scale } : operand;
}

/** One of two addresses, checked once it is chosen rather than each by itself: a
 *  first one that is not valid would be taken for a refusal by `orElse`.
 *  Undefined when they are something else. */
function chosenAddress(
  ctx: CompileCtx,
  operands: [Scalar, Scalar],
  encode: (a: InputParam, b: InputParam) => Hex,
): Scalar | undefined {
  const raw = operands.map((o) =>
    kindOf(o) !== "Address"
      ? undefined
      : !isRuntimeValue(o)
        ? materializeWord(ctx, o)
        : uncheckedWord(o.param)?.raw,
  );
  const [a, b] = raw;
  if (!a || !b) return undefined;
  const read = staticCallParam(ctx.core, encode(a, b));
  return liveRead(
    checkedWordParam(ctx.core, read, "(address)", [0n], "address", read),
    "address",
  );
}

/** An address to try as the contract gave it: checked, one that is not valid
 *  would be taken for a refusal and give the fallback. */
const attempted = (ctx: CompileCtx, o: Scalar): Scalar => {
  const raw =
    isRuntimeValue(o) && kindOf(o) === "Address" && uncheckedWord(o.param);
  return raw ? { ...o, param: firstWordParam(ctx, raw.raw) } : o;
};

const known = (operand: Scalar): Known => {
  if (isRuntimeValue(operand))
    throw new ErrorException("a live value has no plain form");
  return operand;
};

/** An input as it is given to a contract: what is known already goes as it is,
 *  as a list has no operand. */
const given = async (input: ExpressionInput, lower: Lower): Promise<Data> => {
  const { expression } = wrap(input);
  return expression.kind === "known"
    ? expression.value
    : known(await lower(input));
};

const plainFace = (module: Module, chain?: number): Face => ({
  async read({ target, abi, fn, args, type, word, decimals }, lower) {
    const [address, ...values] = await Promise.all(
      [target, ...args].map((input) => given(input, lower)),
    );
    const answer = await ask(
      module,
      unwrap(address) as Address,
      abi,
      fn,
      values,
      encodeCalldata(fn, values),
      chain,
    );
    const several = fn.outputs.length > 1 ? (answer as unknown[]) : [answer];
    const value = word === undefined ? answer : flat(fn.outputs, several)[word];
    return /^u?int/.test(type)
      ? abiNumber(type, value as bigint | number, decimals)
      : (abiValue({ type }, value) as Known);
  },
  async orElse(a, b, lower) {
    try {
      return await lower(a);
    } catch (error) {
      if (!isChainFailure(error)) throw error;
      return lower(b);
    }
  },
  async plainOnly({ inputs, compute }, lower) {
    const values = await Promise.all(inputs.map((i) => given(i, lower)));
    return constOperand(await compute(...values.map(unwrap)));
  },
});

const onchainFace = (ctx: CompileCtx, helper: string): Face => ({
  ctx,
  async read({ target, fn, args, word, decimals }, lower) {
    const contract = async (): Promise<ReadTarget> => {
      const operand = await lower(target);
      if (kindOf(operand) !== "Address")
        throw new ErrorException(
          `@${helper}! reads a contract: its live target must resolve to an address, got a ${kindOf(operand)} value`,
        );
      if (!isRuntimeValue(operand)) return String(operand) as Address;
      return materializeWord(ctx, operand);
    };
    const argument = async (input: ExpressionInput) => {
      const { expression } = wrap(input);
      if (expression.kind === "known") return { value: expression.value };
      return operandNode(await lower(input));
    };
    const operand = await callReadOperand(
      ctx,
      await contract(),
      fn,
      await Promise.all(args.map(argument)),
      word === undefined ? undefined : BigInt(word),
    );
    return decimals ? { ...operand, scale: decimals } : operand;
  },
  async orElse(a, b, lower) {
    const first = await lower(a);
    if (!isRuntimeValue(first)) return first;
    const { expression } = b;
    if (expression.kind === "plainOnly" && !expression.refusal) return first;
    const second = await lower(b);
    return (
      chosenAddress(ctx, [first, second], encodeOrElse) ??
      chosen(ctx, alike(attempted(ctx, first), second), encodeOrElse)
    );
  },
  async plainOnly({ refusal }) {
    throw new ErrorException(
      refusal ?? `@${helper}! has a value that only the plain form can give`,
    );
  },
});

type Inputs<A extends ArgDef[], F, R> = {
  [K in keyof Arguments<A>]:
    | (K extends F ? (K extends R ? Data : Arguments<A>[K]) : Expression)
    | Extract<Arguments<A>[K], undefined>;
};

export interface ValueHelperConfig<
  M extends Module,
  A extends ArgDef[] = ArgDef[],
  F extends A[number]["name"] = never,
  R extends A[number]["name"] = never,
> extends Omit<
    HelperConfigShared<M>,
    "args" | "run" | "compile" | "countsOwnArgs"
  > {
  args: A & RecipeArg[];
  /** The arguments that decide what is read (a market, a token to look up), so
   *  they have to be known when the script is built. `value` gets these as they
   *  are, and each of the others as a {@link Expression}. */
  fixed?: readonly F[];
  /** How an argument becomes what the contract takes: a symbol its address. A
   *  live one is already that. */
  resolve?: Resolvers<M, A, R>;
  /** The one chain its contracts are on. The plain face reads it from any
   *  other, and the on-chain face is refused there. */
  chain?: number;
  /** The value of the helper, for both faces. */
  value: (
    args: Inputs<A, F, R>,
    module: M,
  ) => ExpressionInput | Promise<ExpressionInput>;
  /** What the plain face says for the value: the name of a state. The on-chain
   *  face gives the value itself, which `facesDiffer` says. */
  show?: (value: Data) => LiteralInput;
}

/** A contract that `readTarget` gave, as a value to read from: for a helper
 *  whose `compile` is written by hand, as its plain face does something else. */
export const targetValue = (target: ReadTarget): ExpressionInput =>
  typeof target === "string"
    ? target
    : make({
        kind: "live",
        operand: liveRead(target, "address"),
      });

/** A value as an operand of an expression that is written by hand. */
export const compileValue = (
  ctx: CompileCtx,
  value: ExpressionInput,
): Promise<Scalar> => lowering(onchainFace(ctx, "value"))(value);

/** Define a helper by the value it returns, written once for both faces. */
export function defineValueHelper<
  M extends Module,
  const A extends ArgDef[] = ArgDef[],
  F extends A[number]["name"] = never,
  R extends A[number]["name"] = never,
>({
  fixed = [],
  resolve = {},
  chain,
  value: written,
  show,
  ...config
}: ValueHelperConfig<M, A, F, R>): HelperFunction<M> {
  checkRecipeArgs(config.args);
  for (const name of [...fixed, ...Object.keys(resolve)])
    if (!config.args.some((arg) => arg.name === name))
      throw new ErrorException(
        `helper ${config.name}: it has no argument ${name}`,
      );

  /** A known argument, as `value` gets it. */
  const argument = async (module: M, name: string, value: LiteralInput) => {
    const convert = resolverFor<M>(resolve, name);
    const resolved = convert ? await convert(unwrap(value), module) : value;
    return fixed.includes(name as F) ? dataOf(resolved) : wrap(resolved);
  };

  return defineHelper<M>({
    ...config,
    async run(module, given) {
      const args: Record<string, unknown> = {};
      for (const { name } of config.args)
        if (given[name] !== undefined)
          args[name] = await argument(module, name, given[name]);
      const value = await written(args as Inputs<A, F, R>, module);
      const result = known(await lowering(plainFace(module, chain))(value));
      // The plain helper returns a decimal. Its source contract's unit must
      // not become the unit of an unrelated call that takes this result.
      const plain = result instanceof Num ? result.scale(1n) : result;
      return dataOf(show ? show(plain) : plain);
    },
    async compile(ctx, node) {
      const module = ctx.module as M;
      if (chain !== undefined) {
        const current = await module.getChainId();
        if (current !== chain)
          throw new ErrorException(
            `@${config.name}! reads ${chainLabel(chain)}, and an assertion reads the chain it runs on, ${chainLabel(current)}: use @${config.name}, which reads it when the script is built`,
          );
      }
      const args: Record<string, unknown> = {};
      for (const [i, def] of config.args.entries()) {
        const { name } = def;
        const arg: Node | undefined = node.args[i];
        if (!arg) continue;
        let value: unknown;
        if (isLiveArg(ctx, arg)) {
          const operand = await compileOperand(ctx, arg);
          if (isRuntimeValue(operand)) {
            if (fixed.includes(name as F))
              throw new ErrorException(
                `<${name}> of @${config.name}! must be known when the script is built: it decides what is read`,
              );
            args[name] = make({ kind: "live", operand });
            continue;
          }
          value = operand;
        } else {
          value = await ctx.interpreters.interpretNode(arg);
        }
        args[name] = await argument(
          module,
          name,
          knownArgument(module, def, value),
        );
      }
      const value = await written(args as Inputs<A, F, R>, module);
      return lowering(onchainFace(ctx, config.name))(value);
    },
  });
}
