/**
 * A helper that is one read of one contract, declared once for both faces:
 * `@name` reads it when the script is built, `@name!` when the assertion
 * runs.
 */
import type { Abi, AbiFunction, Address } from "viem";
import { getAbiItem } from "viem";
import { ErrorException, rethrowUnanswered } from "../errors";
import type { Module } from "../Module";
import type { HelperFunction, Node } from "../types";
import { abiNumber, abiValue } from "../utils/abiNumbers";
import { isSpecialArgType } from "../utils/argAlignment";
import type { Arguments } from "../utils/authoring";
import { argument as prepare } from "../utils/authoring";
import { defineHelper, type HelperConfigShared } from "../utils/defineHelper";
import { encodeCalldata } from "../utils/encoders";
import type { ArgDef } from "../utils/schema";
import { coerceArgType, validateArgType } from "../utils/schema";
import { dataOf, type LiteralInput, unwrap } from "../utils/value";
import { ask } from "./ask";
import { compileOperand, operandNode } from "./compile";
import { wordLeaf } from "./narrow-words";
import {
  callReadOperand,
  isLiveArg,
  type ReadArg,
  type ReadTarget,
  readTarget,
} from "./reads";
import { isRuntimeValue } from "./smart-types";
import type { CompileCtx } from "./types";

type Default<M extends Module> =
  | LiteralInput
  | ((module: M) => Promise<LiteralInput>);

// Each recipe input corresponds to one positional, evaluated argument.
export type RecipeArg = ArgDef & {
  rest?: false;
  lazy?: false;
  namedOnly?: false;
  pattern?: false;
};
export function checkRecipeArgs(args: ArgDef[]) {
  for (const def of args)
    if (
      def.rest ||
      def.lazy ||
      def.namedOnly ||
      def.pattern ||
      isSpecialArgType(def.type)
    )
      throw new ErrorException(`<${def.name}> must be a positional value`);
}
export function knownArgument(module: Module, def: ArgDef, raw: unknown) {
  const value = coerceArgType(dataOf(raw), def.type);
  validateArgType(`<${def.name}>`, value, def.type, module.types);
  return dataOf(prepare(def, value));
}

type Native<T> = ReturnType<typeof unwrap<T>>;
export type Resolvers<
  M extends Module,
  A extends ArgDef[],
  K extends keyof Arguments<A> = keyof Arguments<A>,
> = {
  [P in K]?: (
    value: Native<NonNullable<Arguments<A>[P]>>,
    module: M,
  ) => LiteralInput | Promise<LiteralInput>;
};
// Dynamic dispatch follows the same name lookup as validation. The generic
// callback's input type is specific to the field picked by the caller.
export function resolverFor<M extends Module>(map: object, name: string) {
  if (!Object.hasOwn(map, name)) return undefined;
  return (
    map as Record<
      string,
      | ((value: unknown, module: M) => LiteralInput | Promise<LiteralInput>)
      | undefined
    >
  )[name];
}

export interface ReadHelperConfig<
  M extends Module,
  A extends ArgDef[] = ArgDef[],
> extends Omit<
    HelperConfigShared<M>,
    "args" | "run" | "compile" | "countsOwnArgs"
  > {
  args: A & RecipeArg[];
  read: {
    abi: Abi;
    function: string;
    /** The argument that holds the contract to read, or the contract itself
     *  for one the module knows. */
    on: A[number]["name"] | ((module: M) => Address | Promise<Address>);
    /** What that contract has to be ("an ERC-4626 vault"), for the error of
     *  one that does not answer. Leave it out where a revert means something
     *  else: the error is then the contract's own. */
    expects?: string;
    /** The arguments the function takes, in its order. None by default. */
    args?: readonly A[number]["name"][];
    /** What each optional argument is when it is left out. */
    defaults?: Partial<Record<A[number]["name"], Default<M>>>;
    /** How an argument becomes what the contract takes: a symbol its
     *  address. A live one is already that. */
    resolve?: Resolvers<M, A>;
    /** Zero-based ABI word, counting the fields of static structs and arrays. */
    word?: number;
    /** What the plain face returns for the value: the name of a state. The
     *  on-chain face returns the value itself. */
    show?: (value: unknown) => LiteralInput;
  };
}

/** The default of an argument that means the user's own account. */
export const connectedAccount = (module: Module): Promise<Address> =>
  module.getConnectedAccount(true);

/** Define a helper that returns what one function of a contract answers. Every
 *  argument of the on-chain face may be live. */
export function defineReadHelper<
  M extends Module,
  const A extends ArgDef[] = ArgDef[],
>({ read, ...config }: ReadHelperConfig<M, A>): HelperFunction<M> {
  checkRecipeArgs(config.args);
  const { on, expects, args: names = [] } = read;
  const defaults: Partial<Record<string, Default<M>>> = read.defaults ?? {};
  const { resolve = {}, word, show } = read;
  const refuse = (why: string): never => {
    throw new ErrorException(`helper ${config.name}: ${why}`);
  };
  const fn = getAbiItem({ abi: read.abi, name: read.function }) as
    | AbiFunction
    | undefined;
  if (fn?.type !== "function")
    return refuse(`its abi has no function ${read.function}`);
  const leaf =
    word !== undefined && Number.isSafeInteger(word) && word >= 0
      ? wordLeaf(fn.outputs, BigInt(word))
      : undefined;
  const output =
    word === undefined && fn.outputs.length === 1 ? fn.outputs[0] : leaf;
  if (!output)
    return refuse(
      `which of the values of ${read.function} it returns is not clear`,
    );
  if (fn.inputs.length !== names.length)
    refuse(`${read.function} takes ${fn.inputs.length} argument(s)`);
  for (const name of typeof on === "string" ? [on, ...names] : names) {
    const def = config.args.find((arg) => arg.name === name);
    if (!def) refuse(`it has no argument ${name}`);
    else if (
      def.optional &&
      (!Object.hasOwn(defaults, name) || defaults[name] === undefined)
    )
      refuse(`<${name}> is optional and has no default`);
  }

  const contractAddress = (value: LiteralInput): Address => {
    validateArgType(`@${config.name} target`, value, "address");
    return unwrap(value) as Address;
  };
  const defaultOf = async (module: M, name: string): Promise<LiteralInput> => {
    const value = defaults[name];
    if (value === undefined)
      throw new ErrorException(`Missing default for ${name}`);
    return typeof value === "function" ? value(module) : value;
  };
  const resolved = async (module: M, name: string, value: LiteralInput) => {
    const convert = resolverFor<M>(resolve, name);
    return convert ? convert(unwrap(value), module) : value;
  };

  const resolveKnown = (module: M, name: string, raw: unknown) => {
    const def = config.args.find((arg) => arg.name === name)!;
    return resolved(module, name, knownArgument(module, def, raw));
  };
  /** An argument of the on-chain face, for a call. */
  const argument = async (
    ctx: CompileCtx,
    name: string,
    node: Node | undefined,
  ): Promise<ReadArg> => {
    const module = ctx.module as M;
    if (!node) return { value: await defaultOf(module, name) };
    if (!resolverFor(resolve, name)) return node;
    const value = isLiveArg(ctx, node)
      ? await compileOperand(ctx, node)
      : await ctx.interpreters.interpretNode(node);
    return isRuntimeValue(value)
      ? operandNode(value)
      : { value: await resolveKnown(module, name, value) };
  };

  return defineHelper<M>({
    // One read, and nothing else.
    inTitles: true,
    ...config,
    async run(module, given) {
      const value = async (name: string): Promise<LiteralInput> =>
        given[name] === undefined
          ? defaultOf(module, name)
          : resolved(module, name, given[name]);
      const address = contractAddress(
        typeof on === "string" ? await value(on) : await on(module),
      );
      const args = await Promise.all(names.map(value));
      const data = encodeCalldata(fn, args);
      let answer: unknown;
      try {
        const result = await ask(module, address, read.abi, fn, args, data);
        answer = result;
        if (leaf) {
          // viem unwraps a sole output and gives a named tuple as an
          // object in ABI order. Walk the same path the live face selects.
          answer = fn.outputs.length === 1 ? [result] : result;
          for (const index of leaf.path) {
            const fields: unknown[] = Array.isArray(answer)
              ? answer
              : Object.values(answer as Record<string, unknown>);
            answer = fields[Number(index)];
          }
        }
      } catch (err) {
        if (!expects) throw err;
        rethrowUnanswered(err);
        throw new ErrorException(
          `${address} does not look like ${expects} (${fn.name}() reverted or returned no data)`,
        );
      }
      if (show) return dataOf(show(answer));
      return typeof answer === "bigint" || typeof answer === "number"
        ? abiNumber(output.type, answer)
        : abiValue(output, answer);
    },
    async compile(ctx, node) {
      const module = ctx.module as M;
      const nodeOf = (name: string): Node | undefined =>
        node.args[config.args.findIndex((arg) => arg.name === name)];
      const contract = async (): Promise<ReadTarget> => {
        if (typeof on !== "string") return contractAddress(await on(module));
        const target = nodeOf(on);
        if (!target) return contractAddress(await defaultOf(module, on));
        return readTarget(
          ctx,
          `${config.name}!`,
          target,
          resolverFor(resolve, on) &&
            (async (value) =>
              contractAddress(await resolveKnown(module, on, value))),
        );
      };
      return callReadOperand(
        ctx,
        await contract(),
        fn,
        await Promise.all(
          names.map((name) => argument(ctx, name, nodeOf(name))),
        ),
        word === undefined ? undefined : BigInt(word),
      );
    },
  });
}
