import type { Chain } from "viem";
import * as viemChains from "viem/chains";
import type { BindingsManager } from "../BindingsManager";
import { ErrorException } from "../errors";
import {
  type ArrayExpressionNode,
  BindingsSpace,
  type CommandExpressionNode,
  type DestructurePatternNode,
  type DestructureSlot,
  type Node,
  NodeType,
  type NumericLiteralNode,
} from "../types";
import { isNum } from "./args";
import { registeredChains } from "./chains";
import { literalNumber } from "./literalNumber";
import { Num } from "./Num";
import type { CustomArgType } from "./schema";
import { fieldItem } from "./schema";
import { isTagged, text, type Value } from "./value";

/**
 * Map of viem chain export name → chain id (e.g. `mainnet` → 1,
 * `optimism` → 10). Built once at module load from `viem/chains`.
 */
const chainNameToId: Record<string, number> = Object.entries(viemChains).reduce(
  (acc, [name, chain]) => {
    if (chain && typeof chain === "object" && "id" in chain) {
      const id = (chain as Chain).id;
      if (typeof id === "number") acc[name] = id;
    }
    return acc;
  },
  Object.create(null) as Record<string, number>,
);

/** Chain id for a script-level chain name: a chain some module declared
 *  (its `key`) first, then viem's export names. */
export function chainIdForName(name: string): number | undefined {
  const declared = registeredChains().find((c) => c.key === name);
  return declared?.id ?? chainNameToId[name];
}

/** Script-level name for a chain id (the reverse of `chainIdForName`). */
export function chainNameForId(chainId: number): string | undefined {
  const declared = registeredChains().find((c) => c.id === chainId);
  if (declared) return declared.key;
  return Object.entries(chainNameToId).find(([, id]) => id === chainId)?.[0];
}

/** Every name `chainIdForName` accepts: declared keys, then viem's. */
export function chainNames(): string[] {
  const declared = registeredChains().map((c) => c.key);
  return [
    ...declared,
    ...Object.keys(chainNameToId).filter((n) => !declared.includes(n)),
  ];
}

/** Convert to a JS number only after checking the exact value. */
function chainId(value: unknown): number | undefined {
  if (isNum(value)) {
    if (typeof value === "number")
      return Number.isSafeInteger(value) && value > 0 ? value : undefined;
    const n = Num(value);
    if (!n.isInteger()) return undefined;
    const id = Number(n.toBigInt());
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
  }
  if (isTagged(value) && value.kind === "Text") value = value.value;
  return typeof value === "string" ? chainIdForName(value) : undefined;
}

/**
 * Resolve a value coming from a `chain`-typed arg/opt to a numeric chain id.
 * Accepts either a numeric chain id or a chain name: a key declared by a
 * module (`chiadoX`) or a viem chain export name like `mainnet`, `optimism`,
 * `base`. Throws on unknown values.
 */
export function resolveChainId(value: unknown): number {
  const id = chainId(value);
  if (id !== undefined) return id;
  throw new ErrorException(
    `unknown chain "${String(value)}": pass a numeric chain id or a camelCase viem chain name (e.g. mainnet, baseSepolia, polygonZkEvm)`,
  );
}

/**
 * The `chain` custom arg type: a numeric chain id or a chain name. Shared
 * by every module that takes chain-valued args/opts (std `switch`,
 * contracts `deploy`/`verify` mirror opts); each module exposes it through
 * its own `types` map.
 */
export const chainArgType: CustomArgType = {
  validate(name, value) {
    if (chainId(value) !== undefined) return;
    throw new ErrorException(
      `${name} must be a chain id or a camelCase viem chain name (e.g. mainnet, baseSepolia, polygonZkEvm), got ${value}`,
    );
  },
  completions() {
    return chainNames().map(fieldItem);
  },
};

/** Wallet preparation and multichain forks both look ahead without running
 * helpers. An invalid expression is left to validation and execution. */
function chainLiteral(
  node: Node | undefined,
  bindings: BindingsManager,
): Value | undefined {
  switch (node?.type) {
    case NodeType.VariableIdentifier:
      return (
        bindings.getBindingValue(node.value, BindingsSpace.USER) ?? undefined
      );
    case NodeType.Bareword:
    case NodeType.StringLiteral:
      return text(String(node.value));
    case NodeType.NumberLiteral:
      try {
        return literalNumber(node as NumericLiteralNode);
      } catch {
        return undefined;
      }
  }
}

export function resolveChainNode(
  node: Node | undefined,
  bindings: BindingsManager,
): number | undefined {
  return chainId(chainLiteral(node, bindings));
}

/** Read all slots before writing any, including when a computed value
 * hides a previous literal. The scan only keeps scalar chain candidates. */
export function trackChainAssignment(
  command: CommandExpressionNode,
  bindings: BindingsManager,
): void {
  if ((command.module ?? "std") !== "std" || command.name !== "set") return;
  const [lhs, rhs] = command.args;
  if (!lhs || !rhs) return;
  const pending: [string, Value | null | undefined][] = [];
  function read(
    slot: DestructureSlot,
    node: Node | DestructureSlot | undefined,
  ) {
    if (slot === null) return;
    if (typeof slot === "string") {
      const value =
        typeof node === "string"
          ? bindings.getBindingValue(node, BindingsSpace.USER)
          : chainLiteral(
              Array.isArray(node) ? undefined : (node ?? undefined),
              bindings,
            );
      pending.push([slot, value]);
      return;
    }
    // A list made entirely of variables parses as a pattern on either side.
    let items: (Node | DestructureSlot | undefined)[] = [node];
    if (Array.isArray(node)) items = node;
    else if (node && typeof node !== "string") {
      if (node.type === NodeType.DestructurePattern)
        items = (node as DestructurePatternNode).slots;
      if (node.type === NodeType.ArrayExpression)
        items = (node as ArrayExpressionNode).elements;
    }
    slot.forEach((s, i) => read(s, items[i]));
  }
  if (lhs.type === NodeType.DestructurePattern)
    read((lhs as DestructurePatternNode).slots, rhs);
  else if (lhs.type === NodeType.VariableIdentifier) read(lhs.value, rhs);
  for (const [name, value] of pending) {
    if (value == null) bindings.setUnresolved(name, rhs);
    else
      bindings.setBinding(
        name,
        value,
        BindingsSpace.USER,
        false,
        undefined,
        true,
      );
  }
}
