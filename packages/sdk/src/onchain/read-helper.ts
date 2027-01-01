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
import { defineHelper, type HelperConfigShared } from "../utils/defineHelper";
import { encodeCalldata, type Param } from "../utils/encoders";
import { dataOf, moduleValue } from "../utils/value";
import { ask } from "./ask";
import {
  categoryFromAbiType,
  compileOperand,
  constantValue,
  operandNode,
} from "./compile";
import {
  callReadOperand,
  isLiveArg,
  type ReadArg,
  type ReadTarget,
  readTarget,
} from "./reads";
import type { CompileCtx } from "./types";

type Default<M extends Module> = Param | ((module: M) => Promise<Param>);

export interface ReadHelperConfig<M extends Module>
  extends Omit<HelperConfigShared<M>, "run" | "compile" | "countsOwnArgs"> {
  read: {
    abi: Abi;
    function: string;
    /** The argument that holds the contract to read, or the contract itself
     *  for one the module knows. */
    on: string | ((module: M) => Address | Promise<Address>);
    /** What that contract has to be ("an ERC-4626 vault"), for the error of
     *  one that does not answer. Leave it out where a revert means something
     *  else: the error is then the contract's own. */
    expects?: string;
    /** The arguments the function takes, in its order. None by default. */
    args?: readonly string[];
    /** What each optional argument is when it is left out. */
    defaults?: Record<string, Default<M>>;
    /** How an argument becomes what the contract takes: a symbol its
     *  address. A live one is already that. */
    resolve?: Record<string, (value: any, module: M) => Param | Promise<Param>>;
    /** Which of the values the function returns, when it returns several. */
    word?: number;
    /** What the plain face returns for the value: the name of a state. The
     *  on-chain face returns the value itself. */
    show?: (value: any) => Param;
  };
}

/** The default of an argument that means the user's own account. */
export const connectedAccount = (module: Module): Promise<Address> =>
  module.getConnectedAccount(true);

/** Define a helper that returns what one function of a contract answers. Every
 *  argument of the on-chain face may be live. */
export function defineReadHelper<M extends Module>({
  read,
  ...config
}: ReadHelperConfig<M>): HelperFunction<M> {
  const { on, expects, args: names = [], defaults = {} } = read;
  const { resolve = {}, word, show } = read;
  const refuse = (why: string): never => {
    throw new ErrorException(`helper ${config.name}: ${why}`);
  };
  const fn = getAbiItem({ abi: read.abi, name: read.function }) as
    | AbiFunction
    | undefined;
  if (!fn) return refuse(`its abi has no function ${read.function}`);
  const output = fn.outputs[word ?? 0];
  if (!output || (word === undefined && fn.outputs.length > 1))
    refuse(`which of the values of ${read.function} it returns is not clear`);
  if (fn.inputs.length !== names.length)
    refuse(`${read.function} takes ${fn.inputs.length} argument(s)`);
  for (const name of typeof on === "string" ? [on, ...names] : names) {
    const def = config.args.find((arg) => arg.name === name);
    if (!def) refuse(`it has no argument ${name}`);
    else if (def.optional && !(name in defaults))
      refuse(`<${name}> is optional and has no default`);
  }
  const cat = categoryFromAbiType(output.type);
  const defaultOf = async (module: M, name: string): Promise<Param> => {
    const value = defaults[name];
    return typeof value === "function" ? value(module) : value;
  };
  const resolved = async (module: M, name: string, value: Param) =>
    resolve[name] ? resolve[name](value, module) : value;

  /** An argument of the on-chain face, for a call. */
  const argument = async (
    ctx: CompileCtx,
    name: string,
    node: Node | undefined,
  ): Promise<ReadArg> => {
    const module = ctx.module as M;
    if (!node) return { value: await defaultOf(module, name) };
    if (!resolve[name]) return node;
    if (!isLiveArg(ctx, node))
      return {
        value: await resolved(
          module,
          name,
          (await ctx.interpreters.interpretNode(node)) as Param,
        ),
      };
    const operand = await compileOperand(ctx, node);
    return operand.kind === "const"
      ? { value: await resolved(module, name, constantValue(operand)) }
      : operandNode(operand);
  };

  return defineHelper<M>({
    // One read, and nothing else.
    inTitles: true,
    ...config,
    async run(module, given) {
      const value = async (name: string): Promise<Param> =>
        given[name] === undefined
          ? defaultOf(module, name)
          : resolved(module, name, moduleValue(given[name]));
      const address = (
        typeof on === "string" ? await value(on) : await on(module)
      ) as Address;
      const args = await Promise.all(names.map(value));
      const data = encodeCalldata(fn, args);
      let answer: Param;
      try {
        const result = await ask(module, address, read.abi, fn, args, data);
        answer = (
          word === undefined ? result : (result as unknown[])[word]
        ) as Param;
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
        if (typeof on !== "string") return on(module);
        const target = nodeOf(on);
        if (!target) return (await defaultOf(module, on)) as Address;
        return readTarget(
          ctx,
          `${config.name}!`,
          target,
          resolve[on] &&
            (async (value) =>
              (await resolved(module, on, value as Param)) as Address),
        );
      };
      return callReadOperand(
        ctx,
        await contract(),
        fn,
        await Promise.all(
          names.map((name) => argument(ctx, name, nodeOf(name))),
        ),
        cat,
        word === undefined ? undefined : BigInt(word),
      );
    },
  });
}
