import type {
  ArrayExpressionNode,
  DestructurePatternNode,
  DestructureSlot,
  HelperFunctionNode,
  Node,
} from "@evmcrispr/sdk";
import { isNum, NodeType, Num } from "@evmcrispr/sdk";
import type { NumericLiteralNode } from "@evmcrispr/sdk/host";
import type { AbiFunction, AbiParameter } from "viem";
import { parseAbiItem } from "viem";
import { literalNumber, outOfLimits } from "../literals";

/**
 * What a script writes with decimals. Where a whole number is needed, `2.5`
 * is most likely an amount without its unit, so it is refused, while the
 * decimals a calculation leaves are cut by the contract call. Which of the
 * two a number is can only be told from the text.
 */
export type Written = Num | string | undefined | Written[];

/** What the variables of a block were last given, in the text. */
export class WrittenScope {
  #given = new Map<string, Written>();
  #outer?: WrittenScope;

  constructor(outer?: WrittenScope) {
    this.#outer = outer;
  }

  /** Read the whole right hand side before assigning any slot: the names
   *  on the two sides can overlap. A capture has no value in the text. */
  set(target: DestructureSlot, value?: Node): void {
    this.#assign(target, value && this.written(value));
  }

  #assign(slot: DestructureSlot, written: Written): void {
    if (slot === null) return;
    if (typeof slot === "string") {
      this.#given.set(slot, written);
      return;
    }
    // Like std:set, a pattern takes a scalar as a list of one.
    const items = Array.isArray(written) ? written : [written];
    slot.forEach((part, i) => this.#assign(part, items[i]));
  }

  #get(slot: DestructureSlot): Written {
    if (slot === null) return undefined;
    if (Array.isArray(slot)) return slot.map((part) => this.#get(part));
    for (
      let scope: WrittenScope | undefined = this;
      scope;
      scope = scope.#outer
    ) {
      if (scope.#given.has(slot)) return scope.#given.get(slot);
    }
    return undefined;
  }

  /** The text a node writes, to read a signature from. */
  text(node: Node): string | undefined {
    const written = this.written(node);
    return typeof written === "string" ? written : undefined;
  }

  /** The number `node` writes with decimals: the literal `2.5`, `@num(2.5)`,
   *  `@num("2.5")`, or a variable given one. Keep text for signatures
   *  and `@num`, and each item's value for lists and destructuring.
   *  The result of an operator is a calculation, and so is a rate
   *  like `1000e18/mo`. */
  written(node: Node): Written {
    switch (node.type) {
      case NodeType.NumberLiteral: {
        const literal = node as NumericLiteralNode;
        return literal.perTime || outOfLimits(literal)
          ? undefined
          : withDecimals(literalNumber(literal));
      }
      case NodeType.StringLiteral:
      case NodeType.Bareword:
        return String(node.value);
      case NodeType.VariableIdentifier:
        return this.#get(String(node.value));
      case NodeType.DestructurePattern:
        return this.#get((node as DestructurePatternNode).slots);
      case NodeType.ArrayExpression:
        return (node as ArrayExpressionNode).elements.map((item) =>
          this.written(item),
        );
      case NodeType.HelperFunctionExpression: {
        const { name, module = "std", args } = node as HelperFunctionNode;
        if (name !== "num" || module !== "std" || args.length !== 1)
          return undefined;
        const written = this.written(args[0]);
        return writtenFraction(written);
      }
      default:
        return undefined;
    }
  }
}

/** The inputs of `name(types)` or `constructor(types)`, with or without
 *  outputs after them; none when the text is not a signature. */
export function abiInputs(
  signature: string | undefined,
): readonly AbiParameter[] {
  const open = signature?.indexOf("(") ?? -1;
  if (!signature || open < 0) return [];
  let depth = 0;
  for (let i = open; i < signature.length; i++) {
    if (signature[i] === "(") depth++;
    else if (signature[i] === ")" && --depth === 0) {
      try {
        const types = signature.slice(open, i + 1);
        return (parseAbiItem(`function f${types}`) as AbiFunction).inputs;
      } catch {
        return [];
      }
    }
  }
  return [];
}

const withDecimals = (value: Num): Num | undefined =>
  value.isInteger() ? undefined : value;

/** In a numeric slot, decimal text is just as explicit as a number. */
export function writtenFraction(value: Written): Num | undefined {
  if (value instanceof Num) return value;
  if (typeof value === "string" && value.includes(".") && isNum(value))
    return withDecimals(Num(value));
}

/** The first number written with decimals where `type` takes a whole one,
 *  lists and tuples included. */
export function misplacedDecimals(
  type: AbiParameter,
  written: Written,
): Num | undefined {
  const list = type.type.match(/\[\d*\]$/);
  if (list || type.type === "tuple") {
    if (!Array.isArray(written)) return undefined;
    const item = (i: number): AbiParameter | undefined =>
      list
        ? { ...type, type: type.type.slice(0, -list[0].length) }
        : (type as { components: readonly AbiParameter[] }).components[i];
    for (const [i, entry] of written.entries()) {
      const of = item(i);
      const found = of && misplacedDecimals(of, entry);
      if (found) return found;
    }
    return undefined;
  }
  return /^u?int\d*$/.test(type.type) ? writtenFraction(written) : undefined;
}

/** `taker` is what needs the whole number: `<amount>`, `--nonce`, `uint256`. */
export const decimalsMessage = (value: Num, taker: string): string =>
  `${value} is written with decimals, and ${taker} takes a whole number. If it is an amount of tokens, write \`@token:amount(<token> ${value})\``;
