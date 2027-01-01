import { type AbiParameter, type Address, type Hex, slice, toHex } from "viem";

/** A value of a call with its type. */
export interface Typed {
  type: string;
  value: unknown;
}

interface Node extends Typed {
  components?: readonly AbiParameter[];
}

/** What the paths of one call start at. */
export interface Roots {
  /** `#`: the arguments. */
  args: { inputs: readonly AbiParameter[]; values: readonly unknown[] };
  /** `@`: the transaction. */
  container: {
    from?: Address;
    to: Address;
    value: bigint;
    chainId: number;
  };
  /** `$`: the descriptor. */
  file: unknown;
}

/** The descriptor does not fit the call, or uses what is not supported. */
export class Undescribed extends Error {}

const own = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;

/** A value of the descriptor: `$.metadata.constants.max`. */
export function inFile(file: unknown, path: string): unknown {
  const found = path
    .slice(2)
    .split(".")
    .reduce((at: unknown, key) => own(at, key), file);
  if (found === undefined) throw new Undescribed(`no ${path}`);
  return found;
}

const SLICE = /^\[((?:-?\d+)?):((?:-?\d+)?)\]$/;
const INDEX = /^\[(-?\d+)\]$/;

/** `path` from inside of the group at `base`. */
export const joined = (base: string, path: string): string =>
  /^[#@$]/.test(path) || !base ? path : `${base}.${path}`;

/** Whether a segment stands for several elements. */
function many(node: Node, segment: string): [number, number] | undefined {
  const elements = arrayOf(node);
  if (!elements) return undefined;
  if (segment === "[]") return [0, elements.length];
  const cut = SLICE.exec(segment);
  if (!cut) return undefined;
  const at = (text: string, otherwise: number) => {
    if (!text) return otherwise;
    const n = Number(text);
    return Math.min(
      elements.length,
      Math.max(0, n < 0 ? elements.length + n : n),
    );
  };
  const from = at(cut[1], 0);
  return [from, Math.max(from, at(cut[2], elements.length))];
}

const arrayOf = (node: Node): readonly unknown[] | undefined =>
  /\]$/.test(node.type) && Array.isArray(node.value) ? node.value : undefined;

const elementOf = (node: Node, index: number): Node => {
  const elements = arrayOf(node);
  const at = index < 0 ? (elements?.length ?? 0) + index : index;
  if (!elements || at < 0 || at >= elements.length)
    throw new Undescribed("no such element");
  return {
    type: node.type.replace(/\[\d*\]$/, ""),
    value: elements[at],
    components: node.components,
  };
};

function step(node: Node, segment: string): Node {
  const index = INDEX.exec(segment);
  if (index) return elementOf(node, Number(index[1]));
  const cut = SLICE.exec(segment);
  if (cut) return bytesOf(node, cut[1], cut[2]);
  if (node.type !== "tuple" || !node.components)
    throw new Undescribed(`no ${segment}`);
  return named(node.components, node.value, segment);
}

function named(
  components: readonly AbiParameter[],
  value: unknown,
  name: string,
): Node {
  const at = components.findIndex((c) => c.name === name);
  if (at < 0) throw new Undescribed(`no ${name}`);
  // Of a tuple without all its names, viem gives a list.
  const found = Array.isArray(value) ? value[at] : own(value, name);
  if (found === undefined) throw new Undescribed(`no ${name}`);
  const { type } = components[at];
  return {
    type,
    value: found,
    components: (components[at] as { components?: readonly AbiParameter[] })
      .components,
  };
}

/** Some of the bytes of a value of one word, of `bytes` or of a text. */
function bytesOf(node: Node, from: string, to: string): Node {
  const { type, value } = node;
  const hex: Hex | undefined =
    typeof value === "bigint" || typeof value === "number"
      ? type.startsWith("uint")
        ? toHex(BigInt(value), { size: Number(type.slice(4) || 256) / 8 })
        : undefined
      : type === "string"
        ? toHex(value as string)
        : /^(bytes|address)/.test(type)
          ? (value as Hex)
          : undefined;
  if (!hex) throw new Undescribed(`no bytes in a ${type}`);
  const size = (hex.length - 2) / 2;
  const at = (text: string, otherwise: number) => {
    const n = text ? Number(text) : otherwise;
    return n < 0 ? size + n : n;
  };
  const [start, end] = [at(from, 0), at(to, size)];
  if (start < 0 || end < start) throw new Undescribed("no such bytes");
  // Of fewer bytes, those there are.
  return {
    type: "bytes",
    value:
      start >= size || start === end
        ? "0x"
        : slice(hex, start, Math.min(end, size)),
  };
}

/**
 * What a path of the call selects. Where it stands for several elements it
 * takes the one that `turns` says, in order; `sizes` gets how many there are at
 * the first of those that `turns` does not say, and nothing is returned.
 */
export function select(
  roots: Roots,
  path: string,
  turns: readonly number[],
): { node: Typed } | { from: number; to: number } {
  const segments = path.split(".");
  if (segments[0] === "@") {
    const { container } = roots;
    const type = {
      from: "address",
      to: "address",
      value: "uint256",
      chainId: "uint256",
    };
    const key = segments[1] as keyof typeof type;
    if (
      segments.length !== 2 ||
      !Object.hasOwn(type, key) ||
      container[key] === undefined
    )
      throw new Undescribed(`no ${path}`);
    return { node: { type: type[key], value: container[key] } };
  }
  if (segments[0] === "#") segments.shift();
  let node: Node = {
    type: "tuple",
    value: roots.args.values,
    components: roots.args.inputs,
  };
  let turn = 0;
  for (const segment of segments) {
    const range = many(node, segment);
    if (!range) {
      node = step(node, segment);
      continue;
    }
    if (turn >= turns.length) return { from: range[0], to: range[1] };
    node = elementOf(node, turns[turn++]);
  }
  return { node };
}
