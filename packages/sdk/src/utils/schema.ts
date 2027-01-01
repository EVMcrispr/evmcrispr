import type { AbiFunction } from "viem";
import { isAddress, toFunctionSignature, toHex } from "viem";
import { ErrorException } from "../errors";
import type {
  Binding,
  CompletionContext,
  CompletionItem,
  Node,
} from "../types";
import { BindingsSpace, NodeType } from "../types";
import { abiBindingKey, fetchAbi } from "./abis";
import { isBoolean, isHexString, isNum, isString } from "./args";
import { checkedRange, roundExactInteger } from "./checkedArithmetic";
import { Num } from "./Num";
import { taskOf } from "./taskReference";
import {
  type Data,
  dataOf,
  displayAddress,
  isPositionalArray,
  isTagged,
} from "./value";
import {
  isFunctionSignature,
  isReadAbiSignature,
  parseReadAbiParamTypes,
  parseSignatureParamTypes,
  toReadAbiSignature,
} from "./web3";

export interface CustomArgType {
  validate?(argName: string, value: Data): void;
  /** Default completions for arguments of this type. */
  completions?(
    ctx: CompletionContext,
  ): Promise<CompletionItem[]> | CompletionItem[];
  /** Resolve an argument of this type and return bindings to add to the
   *  completion context. Called for commands before the cursor. */
  resolve?(rawValue: string, ctx: CompletionContext): Promise<Binding[]>;
}

export type CustomArgTypes = Record<string, CustomArgType>;

export type ArgType = string | string[];

const BUILTIN_TYPES = new Set<string>([
  "address",
  "array",
  "record",
  "number",
  "string",
  "bytes",
  "bytes32",
  "bool",
  "write-abi",
  "read-abi",
  "any",
  "variable",
  "block",
  "helper",
  "command",
  "keyword",
  "expression",
  "task",
]);

export function isBuiltinType(type: ArgType): boolean {
  if (Array.isArray(type)) return type.every((t) => BUILTIN_TYPES.has(t));
  return BUILTIN_TYPES.has(type);
}

/** What is wrong with a word written where a `keyword` argument is. */
export function wrongKeyword(name: string, node: Node): string {
  if (node.type === NodeType.Bareword)
    return `expected keyword "${name}", got "${node.value}"`;
  return node.value === name
    ? `the keyword ${name} is written without quotes`
    : `expected keyword "${name}"`;
}

export interface ArgDef {
  /** Input accepted by a custom compile face when it differs from the plain
   * face. Exported to hosts that validate live values before dispatch. */
  compileType?: ArgType;
  /** A parameter of a definition written `$name!`: it accepts a live value. */
  live?: boolean;
  /** A number with decimals makes sense here, such as a percentage. Without
   *  it a `number` is whole, and one written with decimals is refused. */
  fractional?: boolean;
  /** Zero has a separate effect, such as closing a stream. Refuse a
   *  nonzero calculation that would truncate to zero on the command face. */
  explicitZero?: boolean;
  /** Identifiers and bitmaps must be whole even when calculated. */
  exactInteger?: boolean;
  /** This block argument accepts an explicit smart payload (`!(...)`). */
  supportsSmartBlock?: boolean;
  /** This field can be compiled from an explicit on-chain expression. */
  runtime?: boolean;
  /** Resolve a static runtime value once before this command expands into calls. */
  snapshot?: boolean;
  /** Optional concrete ABI type for typed callback definitions. */
  abiType?: import("viem").AbiParameter;
  /** What a parameter of a definition is when it is not given. */
  defaultNode?: Node;
  /** The token it is an amount of, in the signature of a definition. */
  tokenNode?: Node;
  /** How a parameter of a definition is written: `fee!: uint256 = 1`. */
  written?: string;
  name: string;
  /** `keyword` is a word that has to be written as it is, the argument's
   *  name: `{ name: "to", type: "keyword" }`. */
  type: ArgType;
  optional?: boolean;
  rest?: boolean;
  /** Only fillable by name (`name:value`), never positionally. Implies
   *  optional; skipped by positional cursors and arity counting. */
  namedOnly?: boolean;
  /** Human-readable description for documentation. */
  description?: string;
  /** Allow a `variable`-typed arg to bind a config variable (`$mod:key`).
   *  Only `set` declares this — config vars are set-only everywhere else. */
  allowConfig?: boolean;
  /** Accept a destructuring assignment in a variable position. */
  pattern?: boolean;
  /**
   * Hand the `run` face the unevaluated AST node instead of its value, so
   * the implementation decides when to interpret it. For example,
   * `@reverts` probes whether a call reverts,
   * which it cannot observe if the framework resolves the call first and
   * throws. `type` still drives completions and the docs; the value-shape
   * validation is skipped, since the implementation receives a node.
   */
  lazy?: boolean;
}

/**
 * Scan backward from `restIndex` to find a `write-abi` or `read-abi` arg
 * whose signature should drive type resolution for the rest params.
 */
export function findAbiArgForRest(
  argDefs: readonly { type: ArgType }[],
  restIndex: number,
): { sigIndex: number; isReadAbi: boolean } | undefined {
  for (let i = restIndex - 1; i >= 0; i--) {
    const t = argDefs[i].type;
    if (t === "write-abi") return { sigIndex: i, isReadAbi: false };
    if (t === "read-abi") return { sigIndex: i, isReadAbi: true };
  }
  return undefined;
}

/**
 * Build a runtime type resolver for a rest arg that follows an ABI-typed arg.
 * Returns `undefined` when no ABI arg precedes the rest arg.
 */
export function buildRuntimeResolver(
  argDefs: ArgDef[],
  restIndex: number,
): ((parsedArgs: Record<string, any>, i: number) => ArgType) | undefined {
  const found = findAbiArgForRest(argDefs, restIndex);
  if (!found) return undefined;
  const sigName = argDefs[found.sigIndex].name;
  const parser = found.isReadAbi
    ? parseReadAbiParamTypes
    : parseSignatureParamTypes;
  return (parsedArgs, i) => {
    const sig = parsedArgs[sigName];
    if (!sig) return "any";
    return parser(sig)[i] ?? "any";
  };
}

export interface OptDef {
  /** As in `ArgDef`: the number may have decimals. */
  fractional?: boolean;
  /** As in `ArgDef`: never truncate a nonzero amount to zero. */
  explicitZero?: boolean;
  /** Identifiers and bitmaps must be whole even when calculated. */
  exactInteger?: boolean;
  /** This field can be compiled from an explicit on-chain expression. */
  runtime?: boolean;
  /** Resolve a static runtime value once before this command expands into calls. */
  snapshot?: boolean;
  /** The EVM type of an option of a definition. */
  abiType?: import("viem").AbiParameter;
  /** What an option of a definition is when it is not given. */
  defaultNode?: Node;
  /** The token it is an amount of, in the signature of a definition. */
  tokenNode?: Node;
  /** How an option of a definition is written: `--to: address = @me`. */
  written?: string;
  name: string;
  type: ArgType;
  /** Human-readable description for documentation. */
  description?: string;
  /** Only available when `VITE_PUBLIC_EXPERIMENTAL` is enabled. */
  experimental?: boolean;
  /** The option still works but should no longer be written: what to
   *  write instead, as a sentence. The analysis pass reports each use as
   *  a warning carrying this text. */
  deprecated?: string;
}

/**
 * Declared module configuration variable, addressed as `$<module>:<name>`.
 * Written only with `set`; read by the owning module via `getConfigBinding`.
 * Declarations live in a module's `src/configs.ts` and must stay literal-only
 * (docs generation parses them straight from source).
 */
export interface ConfigDef {
  /** Omit the value from editor lookups, caches and hover. Defaults to
   * true for credential names ending in Key or Jwt. */
  sensitive?: boolean;
  /** Key without the module prefix, e.g. `tokenlist`. Letters/digits only. */
  name: string;
  /** Builtin ArgType tag used to validate `set` values. */
  type: ArgType;
  /** Human-readable description for completions, hover and docs. */
  description: string;
  /** Default when unset. May contain a `{chainId}` placeholder. */
  default?: string;
}

/**
 * A chain a module ships that viem doesn't know about (devnets, app-chains).
 * Declarations live in a module's `src/chains.ts` and must stay literal-only:
 * codegen and docs import them, and hosts (terminal, CLI) read them before
 * any module code runs. Registered as soon as the module is `use`d.
 */
export interface ChainDef {
  id: number;
  /** Identifier scripts use wherever a chain is named (`switch chiadoX`,
   *  `@eez:on(chiadoX …)`), in the camelCase style of viem's chain names.
   *  Letters and digits only. */
  key: string;
  /** Human name, shown wherever a chain is labelled. */
  name: string;
  /** Default JSON-RPC endpoint; hosts may override it per chain id. */
  rpcUrl: string;
  nativeCurrency?: { name: string; symbol: string; decimals: number };
  /** Block explorer for links. */
  explorerUrl?: string;
  /** Etherscan-compatible API of that explorer (e.g. Blockscout's
   *  `<backend>/api`), used for source verification. Defaults to
   *  `<explorerUrl>/api`. */
  explorerApiUrl?: string;
  testnet?: boolean;
  /** Endpoint that prices and admits transactions on this chain before
   *  they are sent: an EEZ composer front, answering `eez_quoteFee`. When
   *  it quotes a transaction (one that crosses chains), the executor sends
   *  it at the quoted fees, and a local key submits it there. A module may
   *  declare a chain viem already knows (keeping viem's key, name and RPC)
   *  only to add this. */
  gateway?: string;
  /** Most a gateway's quote may commit a transaction on this chain to, in
   *  wei of the native token (`gas × maxFeePerGas`), as a decimal string.
   *  A quote above it is not used: the transaction goes out unpriced and
   *  the gateway refuses it. Default `DEFAULT_GATEWAY_MAX_FEE`. */
  gatewayMaxFee?: string;
  /** Revert selectors that show a transaction crosses chains when it is
   *  simulated on the chain's own RPC (`eth_call`), outside the composed
   *  block it needs: an EEZ registry's gate errors. A transaction nobody
   *  marked `crossChain` (a queued Safe transaction, a hand-written call to
   *  a proxy) is shown to a third-party gateway only when its revert data
   *  starts with one. Any contract can revert with those bytes on purpose,
   *  so declare them only where showing a transaction to the gateway before
   *  it is broadcast costs nothing (a testnet), never on a chain with real
   *  value. */
  crossChainReverts?: string[];
  /** The contract that tells cross-chain proxies apart on this chain (an
   *  EEZ registry: `authorizedProxies(address)` is true only for a proxy it
   *  created). A transaction nobody marked `crossChain` that calls such a
   *  proxy, directly or (traced on the chain's own RPC, when it can
   *  trace) from inside another contract, is shown to a third-party
   *  gateway: unlike a revert, the registry's answer cannot be forged, so
   *  it is safe on any chain. */
  crossChainRegistry?: string;
}

/**
 * A gateway for a chain viem already knows, which the module gives one
 * without declaring the chain again: viem's own definition (its contracts,
 * explorers, formatters) stays the chain everyone uses.
 */
export interface ChainGatewayDef {
  id: number;
  gateway: string;
  gatewayMaxFee?: string;
  crossChainReverts?: string[];
  crossChainRegistry?: string;
}

/** What a module's `src/chains.ts` lists: chains it ships, and gateways
 *  for chains viem knows. */
export type ModuleChainDef = ChainDef | ChainGatewayDef;

export function isChainGatewayDef(def: ModuleChainDef): def is ChainGatewayDef {
  return !("rpcUrl" in def);
}

/**
 * Coerce integer values (Num or bigint) passed where `bytes32` is expected
 * into a left-padded 32-byte hex string, mirroring Solidity's
 * `bytes32(uint256(...))` cast. Negative integers wrap two's-complement.
 * Anything else — including short hex strings, whose padding direction is
 * ambiguous — passes through unchanged for `validateArgType` to judge.
 */
export function coerceArgType(value: any, type: ArgType): any {
  if (
    (type === "read-abi" || type === "write-abi") &&
    isTagged(value) &&
    value.kind === "Text"
  )
    return value.value;
  if (type !== "bytes32") return value;
  let big: bigint;
  if (value instanceof Num) {
    if (!value.isInteger()) return value;
    big = roundExactInteger(value, "trunc").toBigInt();
  } else if (typeof value === "bigint") {
    big = checkedRange(value, value < 0n);
  } else {
    return value;
  }
  return toHex(BigInt.asUintN(256, big), { size: 32 });
}

/**
 * What a command gets for a number it declares whole: the decimals of a
 * calculation are cut towards zero. A number written with decimals was
 * refused before the script started.
 */
export function wholeArg(
  value: any,
  {
    type,
    fractional,
    explicitZero,
    exactInteger,
  }: Pick<ArgDef, "type" | "fractional" | "explicitZero" | "exactInteger">,
  label: string,
): any {
  if (type !== "number" || fractional) return value;
  // Decimal text is an input, never a calculated remainder.
  if (!(value instanceof Num)) {
    if (isNum(value) && !Num(value).isInteger())
      throw new ErrorException(`${label} must be a whole number, got ${value}`);
    return value;
  }
  if (value.isInteger()) return value;
  const whole = value.truncBigInt();
  if (explicitZero && whole === 0n)
    throw new ErrorException(
      `${label} must not round to zero. Use 0 explicitly.`,
    );
  if (exactInteger)
    throw new ErrorException(
      `${label} must be a whole number, got ${value.toFractionString()}`,
    );
  return Num(whole);
}

/**
 * A record is an entries array: every element is a `[name, value]` pair
 * with a string-ish name. `[a:1 b:2]` desugars to this shape, but a
 * hand-written `[[a 1] [b 2]]` satisfies it equally — records have no
 * runtime identity beyond their shape.
 */
export function isRecordValue(value: any): boolean {
  return (
    isPositionalArray(value) &&
    value.every(
      (entry) =>
        isPositionalArray(entry) &&
        entry.length === 2 &&
        (isString(entry[0]) || isNum(entry[0])),
    )
  );
}

export function validateArgType(
  name: string,
  value: any,
  type: ArgType,
  customTypes?: CustomArgTypes,
): void {
  if (Array.isArray(type)) {
    const errors: string[] = [];
    for (const t of type) {
      try {
        validateArgType(name, value, t, customTypes);
        return;
      } catch (e: any) {
        errors.push(e.message);
      }
    }
    throw new ErrorException(
      `${name} must be one of [${type.join(", ")}], got ${value}`,
    );
  }

  if (!isBuiltinType(type)) {
    customTypes?.[type]?.validate?.(name, dataOf(value));
    return;
  }

  switch (type) {
    case "address":
      if (isTagged(value) && value.kind === "Address") value = value.value;
      if (typeof value !== "string" || !isAddress(value)) {
        throw new ErrorException(
          `${name} must be a valid address, got ${value}`,
        );
      }
      break;
    case "task":
      if (!taskOf(value))
        throw new ErrorException(
          `${name} needs a task, which a command gives with => [$name], got ${value}`,
        );
      break;
    case "array":
      if (!isPositionalArray(value)) {
        throw new ErrorException(`${name} must be an array, got ${value}`);
      }
      break;
    case "record":
      if (!isRecordValue(value)) {
        throw new ErrorException(
          `${name} must be a record like [a:1 b:2] (entries of [name value] pairs), got ${value}`,
        );
      }
      break;
    case "number":
      if (!isNum(value)) {
        throw new ErrorException(`${name} must be a number, got ${value}`);
      }
      break;
    case "string":
      if (!isString(value) && !isNum(value)) {
        throw new ErrorException(`${name} must be a string, got ${value}`);
      }
      break;
    case "bytes":
      if (!isHexString(value)) {
        throw new ErrorException(`${name} must be a hex string, got ${value}`);
      }
      break;
    case "bytes32":
      if (!isHexString(value) || String(value).length !== 66) {
        throw new ErrorException(
          `${name} must be a bytes32 hex string, got ${value}`,
        );
      }
      break;
    case "bool":
      if (!isBoolean(value)) {
        throw new ErrorException(`${name} must be a boolean, got ${value}`);
      }
      break;
    case "write-abi":
      if (!isFunctionSignature(value)) {
        throw new ErrorException(
          `${name} must be a valid function signature, got ${value}`,
        );
      }
      break;
    case "read-abi":
      if (!isReadAbiSignature(value)) {
        throw new ErrorException(
          `${name} must be a valid read-abi signature like fn(uint256)(bool), got ${value}`,
        );
      }
      break;
    case "any":
    case "variable":
    case "block":
    case "helper":
    case "command":
    case "keyword":
    case "expression":
      break;
  }
}

/**
 * Resolve completions for a given arg type. Used by the completion engine as
 * the default when no command-level override is provided.
 */
export async function completionsForType(
  type: ArgType,
  ctx: CompletionContext,
  customTypes?: CustomArgTypes,
): Promise<CompletionItem[]> {
  if (Array.isArray(type)) {
    const seen = new Set<string>();
    const results: CompletionItem[] = [];
    for (const t of type) {
      for (const item of await completionsForType(t, ctx, customTypes)) {
        if (!seen.has(item.label)) {
          seen.add(item.label);
          results.push(item);
        }
      }
    }
    return results;
  }

  switch (type) {
    case "address":
      return ctx.bindings
        .getAllBindings({ spaceFilters: [BindingsSpace.USER] })
        .filter((b) =>
          isTagged(b.value)
            ? b.value.kind === "Address" && isAddress(b.value.value)
            : typeof b.value === "string" && isAddress(b.value),
        )
        .map((b) => variableItem(b.identifier));
    case "number":
      return ctx.bindings
        .getAllBindings({ spaceFilters: [BindingsSpace.USER] })
        .filter(
          (b) =>
            b.type === BindingsSpace.USER &&
            (isNum(b.value) || b.syntax?.type === "NumberLiteral"),
        )
        .map((b) => variableItem(b.identifier));
    case "array":
      return [];
    case "bool":
      return [fieldItem("true"), fieldItem("false")];
    case "block":
      return [
        {
          label: "( ... )",
          insertText: "(\n\t$0\n)",
          kind: "field",
          sortPriority: 0,
          isSnippet: true,
        },
      ];
    case "write-abi":
    case "read-abi": {
      const targetNode = ctx.nodeArgs[ctx.argIndex - 1];
      if (!targetNode || !ctx.resolveNode) return [];
      const targetAddress = await ctx.resolveNode(targetNode);
      if (!targetAddress || !isAddress(targetAddress)) return [];

      const { ABI } = BindingsSpace;
      const key = abiBindingKey(ctx.chainId, targetAddress);
      let abi = ctx.bindings.getBindingValue(key, ABI);
      if (!abi) abi = ctx.cache.getBindingValue(key, ABI);
      if (!abi && ctx.offline) return [];
      if (!abi) {
        try {
          const [, fetchedAbi, fetchedChainId] = await fetchAbi(
            targetAddress,
            ctx.client,
          );
          ctx.cache.setBinding(
            abiBindingKey(fetchedChainId, targetAddress),
            fetchedAbi,
            ABI,
            false,
            undefined,
            true,
          );
          abi = fetchedAbi;
        } catch {
          return [];
        }
      }

      const isRead = type === "read-abi";
      return abi
        .filter(
          (item): item is AbiFunction =>
            item.type === "function" &&
            (isRead
              ? item.stateMutability === "view" ||
                item.stateMutability === "pure"
              : item.stateMutability === "nonpayable" ||
                item.stateMutability === "payable"),
        )
        .map((func: AbiFunction) =>
          isRead ? toReadAbiSignature(func) : toFunctionSignature(func),
        )
        .map(fieldItem);
    }
    case "variable":
      return ctx.bindings
        .getAllBindingIdentifiers({ spaceFilters: [BindingsSpace.USER] })
        .map((name: string) => variableItem(name));
    case "helper":
    case "command":
    case "keyword":
    case "expression":
      return [];
    default:
      if (!isBuiltinType(type)) {
        const customType = customTypes?.[type];
        if (customType?.completions && !ctx.offline) {
          return customType.completions(ctx);
        }
      }
      return [];
  }
}

/** Create a field CompletionItem from a string. */
export function fieldItem(s: string): CompletionItem {
  const label = displayAddress(s);
  return {
    label: isAddress(s) ? `${label.slice(0, 6)}..${label.slice(-4)}` : s,
    insertText: s,
    kind: "field",
    sortPriority: 1,
  };
}

/** Create a variable CompletionItem from a string. */
export function variableItem(s: string): CompletionItem {
  return {
    label: s,
    insertText: s,
    kind: "variable",
    sortPriority: 2,
  };
}
