import { decodeLocalCall } from "@evmcrispr/sdk";
import {
  type AbiFunction,
  type Address,
  encodeFunctionData,
  formatUnits,
  getAddress,
  type Hex,
  isAddress,
  parseAbiItem,
  toHex,
} from "viem";
import {
  inFile,
  joined,
  type Roots,
  select,
  type Typed,
  Undescribed,
} from "./paths";
import type {
  CallDescription,
  CallFormat,
  ClearSigningCopy,
  DescribedCall,
  DescribedField,
  Descriptor,
  FieldFormat,
  NameSource,
} from "./types";

/** More fields than anybody reads: the call is shown by its ABI. */
const MOST_FIELDS = 100;

/** The name of the bytes that follow the arguments of a call. */
export const AFTER = "Data after the arguments";

/** The descriptor of a contract: of its exact address on its chain. */
export function descriptorOf(
  copy: ClearSigningCopy,
  chainId: number,
  address: string,
): Descriptor | undefined {
  const key = `${chainId}:${address.toLowerCase()}`;
  return Object.hasOwn(copy.contracts, key)
    ? copy.descriptors[copy.contracts[key]]
    : undefined;
}

/** What a call does by its descriptor. Undefined when it does not describe
 *  that function, or when any part of it cannot be shown as it asks: it is all
 *  or nothing. */
export async function describeCall(
  descriptor: Descriptor,
  call: DescribedCall,
  names: NameSource,
  /** Told why the descriptor was not used. */
  refused?: (reason: string) => void,
): Promise<CallDescription | undefined> {
  const selector = call.data.slice(0, 10).toLowerCase();
  if (!Object.hasOwn(descriptor.formats, selector)) return undefined;
  try {
    return await new Description(
      descriptor,
      descriptor.formats[selector],
      call,
      names,
    ).read();
  } catch (err) {
    refused?.(err instanceof Error ? err.message : String(err));
    return undefined;
  }
}

class Description {
  readonly #format: CallFormat;
  readonly #descriptor: Descriptor;
  readonly #names: NameSource;
  readonly #roots: Roots;
  /** What follows the arguments in the data. */
  readonly #after?: Hex;
  readonly #fields: (DescribedField & { path?: string })[] = [];

  constructor(
    descriptor: Descriptor,
    format: CallFormat,
    call: DescribedCall,
    names: NameSource,
  ) {
    this.#format = format;
    this.#descriptor = descriptor;
    this.#names = names;
    const fn = parseAbiItem(`function ${format.signature}`) as AbiFunction;
    const { args } = decodeLocalCall([fn], call.data);
    // Arguments written in a way that the contract could read as others.
    const again = encodeFunctionData({ abi: [fn], args }).toLowerCase();
    if (!call.data.toLowerCase().startsWith(again))
      throw new Undescribed("not the encoding of its arguments");
    // Many add a mark of who made the transaction, which nobody reads.
    if (call.data.length > again.length)
      this.#after = `0x${call.data.slice(again.length)}`;
    this.#roots = {
      args: { inputs: fn.inputs, values: args },
      container: {
        from: call.from && getAddress(call.from),
        to: getAddress(call.to),
        value: call.value ?? 0n,
        chainId: call.chainId,
      },
      file: {
        metadata: descriptor.metadata,
        display: { definitions: descriptor.definitions ?? {} },
      },
    };
  }

  async read(): Promise<CallDescription> {
    await this.#all(this.#format.fields, "", []);
    const { intent, interpolatedIntent } = this.#format;
    const sentence =
      interpolatedIntent === undefined
        ? undefined
        : this.#sentence(interpolatedIntent);
    const { owner } = this.#descriptor.metadata;
    return {
      intent:
        typeof intent === "string" ? intent : Object.values(intent).join(", "),
      ...(sentence ? { sentence } : {}),
      ...(typeof owner === "string" ? { owner } : {}),
      fields: [
        ...this.#fields.map(({ path: _, ...field }) => field),
        ...(this.#after ? [{ label: AFTER, value: this.#after }] : []),
      ],
    };
  }

  /** The sentence with its values, or nothing if one of them is not a field
   *  that is always shown: the intent and the fields are shown then. */
  #sentence(text: string): string | undefined {
    const said = new Set<DescribedField>();
    let whole = true;
    const read = text.replace(
      /\{\{|\}\}|\{([^{}]*)\}/g,
      (written, path: string | undefined) => {
        if (path === undefined) return written[0];
        const plain = (at: string) =>
          at
            .trim()
            .replace(/^#\./, "")
            .replace(/\.\[\]$/, "");
        const found = this.#fields.filter(
          (field) =>
            field.path !== undefined && plain(field.path) === plain(path),
        );
        if (!found.length) whole = false;
        for (const field of found) said.add(field);
        return found.map(({ value }) => value).join(" and ");
      },
    );
    if (!whole) return undefined;
    for (const field of said) field.said = true;
    return read;
  }

  async #all(
    fields: readonly FieldFormat[],
    base: string,
    turns: readonly number[],
  ): Promise<void> {
    for (const written of fields) {
      const field = this.#referred(written);
      if (field.fields) await this.#group(field, field.fields, base, turns);
      else await this.#each(field, base, turns);
    }
  }

  #referred(field: FieldFormat): FieldFormat {
    if (!field.$ref) return field;
    const definition = inFile(this.#roots.file, field.$ref) as FieldFormat;
    const { $ref: _, ...rest } = field;
    return {
      ...definition,
      ...rest,
      params: { ...definition.params, ...field.params },
    };
  }

  /** A group is shown once for each element its path stands for. In a
   *  `bundled` one without a path, the arrays of its fields go together. */
  async #group(
    group: FieldFormat,
    fields: readonly FieldFormat[],
    base: string,
    turns: readonly number[],
  ): Promise<void> {
    const path = group.path === undefined ? base : joined(base, group.path);
    const range = path ? this.#range(path, turns) : undefined;
    if (range) {
      for (let i = range.from; i < range.to; i++)
        await this.#group(group, fields, base, [...turns, i]);
      return;
    }
    if (group.iteration !== "bundled") return this.#all(fields, path, turns);
    const ranges = fields.map((field) => {
      const f = this.#referred(field);
      if (f.path === undefined) return undefined;
      const at = joined(path, f.path);
      if (at.startsWith("$")) return undefined;
      const found = select(this.#roots, at, turns);
      if (!("node" in found)) return found;
      // Like #each, treat a whole array as an implicit final .[].
      const { type, value } = found.node;
      if (type.endsWith("]") && Array.isArray(value))
        return { from: 0, to: value.length };
      return undefined;
    });
    const sizes = new Set(ranges.map((r) => r && r.to - r.from));
    const [size] = sizes;
    if (sizes.size !== 1) throw new Undescribed("lists of different lengths");
    if (typeof size !== "number") return this.#all(fields, path, turns);
    for (let i = 0; i < size; i++)
      for (const [n, field] of fields.entries())
        await this.#all([field], path, [
          ...turns,
          (ranges[n] as { from: number }).from + i,
        ]);
  }

  #range(path: string, turns: readonly number[]) {
    if (path.startsWith("$")) return undefined;
    const found = select(this.#roots, path, turns);
    return "node" in found ? undefined : found;
  }

  async #each(
    field: FieldFormat,
    base: string,
    turns: readonly number[],
  ): Promise<void> {
    if (field.visible === "never") return;
    if (field.encryption) throw new Undescribed("an encrypted value");
    const path =
      field.path === undefined ? undefined : joined(base, field.path);
    if (path !== undefined && !path.startsWith("$")) {
      const found = select(this.#roots, path, turns);
      if (!("node" in found)) {
        for (let i = found.from; i < found.to; i++)
          await this.#each(field, base, [...turns, i]);
        return;
      }
      // A whole list is shown element by element.
      const { type, value } = found.node;
      if (/\]$/.test(type) && Array.isArray(value)) {
        await this.#each({ ...field, path: `${field.path}.[]` }, base, turns);
        return;
      }
    }
    const node: Typed =
      path === undefined || path.startsWith("$")
        ? this.#literal(path === undefined ? field.value : path)
        : (select(this.#roots, path, turns) as { node: Typed }).node;
    if (typeof field.visible === "object") {
      const { ifNotIn, mustMatch } = field.visible;
      const isIn = (list: unknown[]) =>
        list.some((value) => same(node, this.#constant(value)));
      if (mustMatch) {
        if (!isIn(mustMatch))
          throw new Undescribed("a value it does not allow");
        return;
      }
      if (ifNotIn && isIn(ifNotIn)) return;
    }
    if (!field.label) throw new Undescribed("a field without a name");
    if (this.#fields.length >= MOST_FIELDS)
      throw new Undescribed("too many fields");
    const value = await this.#text(field, node, path === "@.value", (written) =>
      this.#parameter(written, base, turns),
    );
    this.#fields.push({
      label: field.label,
      value,
      ...(path === undefined || field.visible === "optional"
        ? {}
        : { path: path.replace(/\.\[\]$/, "") }),
      ...(path === "@.value" ? { sent: true } : {}),
    });
  }

  #literal(value: unknown): Typed {
    const found = this.#constant(value);
    if (typeof found === "string")
      return { type: isAddress(found) ? "address" : "string", value: found };
    if (typeof found === "number" && Number.isSafeInteger(found))
      return { type: "uint256", value: BigInt(found) };
    if (typeof found === "boolean") return { type: "bool", value: found };
    throw new Undescribed("a constant that cannot be shown");
  }

  /** A value of the descriptor, or the one it refers to in itself. */
  #constant(value: unknown): unknown {
    return typeof value === "string" && value.startsWith("$.")
      ? inFile(this.#roots.file, value)
      : value;
  }

  /** What the path of a parameter says of this element. */
  #parameter(path: string, base: string, turns: readonly number[]): unknown {
    if (path.startsWith("$.")) return inFile(this.#roots.file, path);
    const found = select(this.#roots, joined(base, path), turns);
    if (!("node" in found))
      throw new Undescribed("a parameter with several values");
    return found.node.value;
  }

  /** A token gives itself its symbol, so any can call itself USDC: its
   *  address always goes with it. */
  async #token(chainId: number, address: Address) {
    const token = await this.#names.token(chainId, address);
    return token && { ...token, symbol: `${token.symbol} (${address})` };
  }

  async #text(
    { format = "raw", params = {} }: FieldFormat,
    node: Typed,
    sent: boolean,
    at: (path: string) => unknown,
  ): Promise<string> {
    /** `token` or `tokenPath`, and so on. */
    const either = (name: string): unknown => {
      const path = params[`${name}Path`];
      if (typeof path === "string") return at(path);
      return this.#constant(params[name]);
    };
    const chain = (): number => {
      const given = either("chainId");
      if (given === undefined) return this.#roots.container.chainId;
      const id = Number(integer(given));
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new Undescribed("invalid chain id");
      return id;
    };
    const limited = (value: bigint, otherwise: string): string | undefined => {
      const threshold = this.#constant(params.threshold);
      if (threshold === undefined || value < integer(threshold))
        return undefined;
      const message = this.#constant(params.message);
      return typeof message === "string" ? message : otherwise;
    };

    switch (format) {
      case "raw":
        return raw(node);
      case "amount": {
        const value = whole(node);
        const native = this.#names.native(this.#roots.container.chainId);
        if (!native) throw new Undescribed("an unknown currency");
        // The wallet counts transaction value in wei, even if the chain
        // declares different decimals for its currency.
        return (
          limited(value, "All") ??
          amount(value, sent ? { ...native, decimals: 18 } : native)
        );
      }
      case "tokenAmount": {
        const value = whole(node);
        const given = either("token");
        if (given === undefined) throw new Undescribed("an unknown token");
        const token = address(given);
        const natives = [params.nativeCurrencyAddress ?? []].flat();
        const meta = natives.some((n) =>
          same({ type: "address", value: token }, this.#constant(n)),
        )
          ? this.#names.native(chain())
          : await this.#token(chain(), token);
        // Without its decimals the number would say something else.
        if (!meta) throw new Undescribed("an unknown token");
        const message = limited(value, "Unlimited");
        return message === undefined
          ? amount(value, meta)
          : `${message} ${meta.symbol}`;
      }
      case "tokenTicker": {
        const meta = await this.#token(chain(), address(node.value));
        if (!meta) throw new Undescribed("an unknown token");
        return meta.symbol;
      }
      case "addressName": {
        const found = account(node);
        // An account of another kind of chain.
        if (!found) return raw(node);
        const senders = [params.senderAddress ?? []].flat();
        if (
          !senders.some((s) =>
            same({ type: "address", value: found }, this.#constant(s)),
          )
        )
          return found;
        return "Sender";
      }
      case "date": {
        if (params.encoding !== "timestamp")
          throw new Undescribed("a date that is not a time");
        const date = new Date(Number(whole(node)) * 1000);
        if (Number.isNaN(date.getTime())) return raw(node);
        return date.toISOString().replace("T", " ").replace(".000Z", "Z");
      }
      case "duration": {
        const seconds = whole(node);
        const two = (n: bigint) => String(n).padStart(2, "0");
        return [seconds / 3600n, (seconds / 60n) % 60n, seconds % 60n]
          .map(two)
          .join(":");
      }
      case "unit": {
        if (params.prefix === true) throw new Undescribed("a prefix of unit");
        const base = this.#constant(params.base);
        if (typeof base !== "string") throw new Undescribed("no unit");
        return `${formatUnits(whole(node), decimalPlaces(params.decimals ?? 0))}${base}`;
      }
      case "enum": {
        const values = inFile(this.#roots.file, String(params.$ref));
        if (
          typeof values !== "object" ||
          values === null ||
          Array.isArray(values)
        )
          throw new Undescribed("no enum");
        // A boolean is named by its word, "True" too, or by its number.
        const { type, value } = node;
        const isKey = (key: string) =>
          typeof value === "boolean"
            ? [String(value), value ? "1" : "0"].includes(key.toLowerCase())
            : key === String(value) ||
              // Bytes are named by the number they are.
              (type.startsWith("bytes") &&
                /^\d+$/.test(key) &&
                BigInt(key) === integer(value));
        // A boolean or bytes value can have several equivalent keys.
        // Property order must never decide which action the user sees.
        let label: string | undefined;
        for (const [key, name] of Object.entries(values)) {
          if (!isKey(key)) continue;
          if (typeof name !== "string" || !name.trim())
            throw new Undescribed("invalid enum label");
          if (label !== undefined && label !== name)
            throw new Undescribed("conflicting enum labels");
          label = name;
        }
        // One it has no name for is shown as it is.
        if (label === undefined)
          return type.startsWith("bytes") ? String(integer(value)) : raw(node);
        return label;
      }
      default:
        throw new Undescribed(`no format ${format}`);
    }
  }
}

function decimalPlaces(value: unknown): number {
  const places = integer(value);
  if (places < 0n || places > 255n) throw new Undescribed("invalid decimals");
  return Number(places);
}

const amount = (
  value: bigint,
  { symbol, decimals }: { symbol: string; decimals: number },
) => `${formatUnits(value, decimalPlaces(decimals))} ${symbol}`;

function integer(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value))
    return BigInt(value);
  if (typeof value === "string" && value.trim() !== "")
    try {
      return BigInt(value === "0x" ? 0 : value);
    } catch {}
  throw new Undescribed("not a whole number");
}

function whole({ type, value }: Typed): bigint {
  if (type === "bytes" || /^u?int/.test(type)) return integer(value);
  throw new Undescribed(`a ${type} is not a number`);
}

function address(value: unknown): Address {
  // As contracts read one packed with other data: its lowest 20 bytes.
  if (typeof value === "bigint" && value >= 0n)
    return getAddress(toHex(value % (1n << 160n), { size: 20 }));
  if (typeof value === "string" && isAddress(value, { strict: false }))
    return getAddress(value);
  throw new Undescribed("not an address");
}

/** The address in a value, also in the 32 bytes that some keep it in. */
function account({ type, value }: Typed): Address | undefined {
  if (!type.startsWith("bytes")) return address(value);
  const hex = value as Hex;
  const short = /^0x0{24}[\da-f]{40}$/i.test(hex) ? `0x${hex.slice(26)}` : hex;
  return isAddress(short, { strict: false }) ? getAddress(short) : undefined;
}

/** Whether a value of the call is the one a descriptor writes in JSON. */
function same({ type, value }: Typed, written: unknown): boolean {
  if (type === "string") return value === written;
  if (typeof written === "number" && !Number.isSafeInteger(written))
    throw new Undescribed("imprecise comparison value");
  if (typeof value === "bigint" || typeof value === "number")
    return integer(value) === integer(written);
  if (typeof value === "boolean") {
    if (written !== null && typeof written === "object")
      throw new Undescribed("invalid boolean comparison value");
    return value === written || String(value) === written;
  }
  // Bytes compared with a number, where no bytes are zero.
  if (typeof written === "number" && /^0x[\da-f]*$/i.test(String(value)))
    return BigInt(value === "0x" ? 0 : (value as Hex)) === BigInt(written);
  return (
    typeof value === "string" &&
    typeof written === "string" &&
    value.toLowerCase() === written.toLowerCase()
  );
}

/** A value as it is. */
function raw({ type, value }: Typed): string {
  if (type === "address") return getAddress(value as Address);
  if (type === "bool" || /^u?int/.test(type)) return String(value);
  if (type === "string" || type.startsWith("bytes")) return value as Hex;
  throw new Undescribed(`a ${type} cannot be shown`);
}
