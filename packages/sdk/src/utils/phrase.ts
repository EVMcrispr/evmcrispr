import { type Address, isAddress } from "viem";
import type { Module } from "../Module";
import { isRuntimeValue, type Live } from "../onchain/smart-types";
import {
  chainLabel,
  outsideText,
  tokenAmountFormatter,
  tokenLabel,
} from "./format";
import { Num } from "./Num";

type Read = (module: Module) => string | Promise<string>;

/**
 * A text for a box, with `$names` where values go: what `phrase` gives, and
 * the title of a definition in EVML. It is read when it is shown, so it may
 * name a token.
 */
export class Phrase {
  readonly #read: Read;

  constructor(read: Read) {
    this.#read = read;
  }

  /** Its text: at once, unless it has something to read on chain. */
  static read(phrase: Phrase, module: Module): string | Promise<string> {
    return phrase.#read(module);
  }
}

// -- What is checked when it compiles ---------------------------------------

type Lower =
  | ("a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l")
  | ("m" | "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x")
  | ("y" | "z");
type Letter = Lower | Uppercase<Lower>;
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";

/** The name that `S` starts with. */
type NameAt<
  S extends string,
  Name extends string = "",
> = S extends `${infer C}${infer Rest}`
  ? C extends Letter | Digit | "_"
    ? NameAt<Rest, `${Name}${C}`>
    : Name
  : Name;

/** The names in a text: "amount" and "token" of "Wrap $amount of $token". */
export type NamesIn<
  S extends string,
  Found extends string = never,
> = S extends `${string}$${infer Rest}`
  ? NamesIn<Rest, Found | Exclude<NameAt<Rest>, "" | `${Digit}${string}`>>
  : Found;

/** A text written whole: one put together from somewhere (`string`, or a
 *  template with one) does not fit, as nothing cleaned it. */
type Whole<T extends string> = HasHelper<T> extends true ? never : Literal<T>;
// A `string`, also inside a template, makes a pattern key, which {} fits.
// biome-ignore lint/complexity/noBannedTypes: what any pattern key fits.
type Literal<T extends string> = {} extends Record<T, 1> ? never : T;

/** Whether a text calls a helper, as "@token:symbol($token)": only the title
 *  of a definition in EVML may. */
type HasHelper<S extends string> = S extends `${string}@${infer Rest}`
  ? Rest extends `${infer Name}(${string}`
    ? Name extends `${string} ${string}`
      ? HasHelper<Rest>
      : true
    : false
  : false;

/** A text that needs no values. One with `$names` is written with `phrase`.
 *  Take it as `<T extends string>(text: Phrase | Said<T>)`. */
export type Said<T extends string> = [NamesIn<T>] extends [never]
  ? Whole<T>
  : never;

/** What may be put in a text. `undefined` leaves nothing, for a part that may
 *  be missing. */
import {
  type Bytes,
  isTagged,
  type Text,
  type Address as TypedAddress,
} from "./value";
export type Given =
  | Text
  | TypedAddress
  | Bytes
  | string
  | bigint
  | number
  | boolean
  | undefined
  | Num
  | Phrase
  | Live
  | readonly Given[];

type Values<T extends string> = [NamesIn<T>] extends [never]
  ? []
  : [values: { [Name in NamesIn<T>]: Given }];

// -- How a text is shown ----------------------------------------------------

/** A parameter named in a text: `$newOwner`, `$newOwner!`. */
const NAMED = /\$([\p{L}_][\p{L}\p{N}_-]*)!?/gu;

export interface NamedPart {
  name: string;
  at: number;
  length: number;
}

/** Splits `text` at the names in it that are among `names`. Any other stays
 *  in the text. */
export function namedIn(
  text: string,
  names: readonly string[],
): (string | NamedPart)[] {
  const parts: (string | NamedPart)[] = [];
  let from = 0;
  for (const match of text.matchAll(NAMED)) {
    let [written, name] = match;
    // "$first-$last": a name does not end with a dash, nor does "$fee-free"
    // name another value than `fee`.
    while (!names.includes(name) && name.includes("-")) {
      name = name.slice(0, name.lastIndexOf("-"));
      written = `$${name}`;
    }
    if (!names.includes(name)) continue;
    parts.push(text.slice(from, match.index));
    parts.push({ name, at: match.index, length: written.length });
    from = match.index + written.length;
  }
  parts.push(text.slice(from));
  return parts.filter((part) => part !== "");
}

/** What stands for a value that only the chain knows, or that has nothing to
 *  show: "a new owner" for `newOwner`. */
export function standIn(name: string): string {
  const noun = name
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .trim();
  return `${/^([aio]|e(?!u)|u(?!ni|se))/.test(noun) ? "an" : "a"} ${noun}`;
}

/** `text` with what `value` gives in place of the names in it. A value that
 *  nobody knows yet is not named again where the text says what it is already:
 *  "Connect to the pool (known when it runs)", and not "the pool a pool". */
export function fill<T>(
  text: string,
  names: readonly string[],
  value: (name: string) => T,
  isKnown: (name: string) => boolean = () => true,
): (string | T)[] {
  const parts: (string | T)[] = [];
  let before = "";
  for (const part of namedIn(text, names)) {
    if (typeof part === "string") {
      parts.push(part);
      before = part;
      continue;
    }
    const noun = standIn(part.name).replace(/^an? /, "");
    const saysIt = before.toLowerCase().endsWith(`${noun} `);
    parts.push(
      saysIt && !isKnown(part.name) ? "(known when it runs)" : value(part.name),
    );
    before = "";
  }
  return parts;
}

/** The longest hexadecimal value shown: a hash is whole. */
const LONGEST_HEX = 66;

/** The text of a value in a text, cleaned. This is the one place where a value
 *  that somebody else may have written becomes part of a box. */
export function shown(raw: unknown, name: string): Phrase {
  const value = isTagged(raw) ? raw.value : raw;
  return new Phrase((module) => {
    if (value instanceof Phrase) return Phrase.read(value, module);
    if (value === undefined || value === "") return "";
    if (Array.isArray(value))
      return readAll(
        value.flatMap((item, i) => [
          ...(i === 0 ? [] : [i === value.length - 1 ? " and " : ", "]),
          ...(Array.isArray(item)
            ? ["(", shown(item, name), ")"]
            : [shown(item, name)]),
        ]),
        module,
      );

    if (typeof value === "string") {
      if (value.length > LONGEST_HEX && /^0x[0-9a-f]*$/i.test(value))
        return `${value.slice(0, LONGEST_HEX)}…`;
      return outsideText(value) || standIn(name);
    }
    return typeof value === "bigint" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value instanceof Num
      ? String(value)
      : standIn(name);
  });
}

/** Parts one after another, waiting only if one of them has to. */
export function readAll(
  parts: readonly (string | Phrase)[],
  module: Module,
): string | Promise<string> {
  const read = parts.map((part) => readPhrase(part, module));
  return read.some((text) => typeof text !== "string")
    ? Promise.all(read).then((texts) => texts.join(""))
    : read.join("");
}

/** The text to show: at once, unless it names something to be read on chain.
 *  What cannot be read has a stand-in, so this never fails. */
export const readPhrase = (
  text: Phrase | string,
  module: Module,
): string | Promise<string> =>
  typeof text === "string" ? text : Phrase.read(text, module);

/**
 * A text for a box, with its values by name:
 *
 *     phrase("Bridge $amount to $chain", {
 *       amount: tokenAmount(token, value),
 *       chain: chainName(id),
 *     })
 *
 * The text is ours and may hold markdown; every value is cleaned
 * (`outsideText`), as someone else may have written it. Addresses and hashes
 * go in whole: the console shortens them. A value that only the chain knows is
 * said by its name ("a new owner"), so pick a name that reads well.
 *
 * The title of a definition in EVML is the same text, with its parameters.
 */
export function phrase<const T extends string>(
  text: Whole<T>,
  ...[values]: Values<T>
): Phrase {
  const given = (values ?? {}) as Record<string, unknown>;
  const parts = fill(
    text,
    Object.keys(given),
    (name) => shown(given[name], name),
    (name) => !isRuntimeValue(given[name]),
  );
  return new Phrase((module) => readAll(parts, module));
}

// -- Values that say what they are ------------------------------------------

/** How long a token may take to say its name. */
const TIMEOUT = 3_000;

/** What `read` gives, or `otherwise` when it fails or takes too long. */
export async function readInTime(
  read: () => string | Promise<string>,
  otherwise: string,
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(otherwise), TIMEOUT);
      }),
    ]);
  } catch {
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

const asked = (value: unknown) =>
  typeof value === "function" ? value() : value;

const isToken = (token: unknown): token is Address =>
  typeof token === "string" && isAddress(token);

/** From here up an amount has no limit. */
const UNLIMITED = 1n << 255n;

/** "100 USDC"; "USDC" for an amount that is no plain number (one known only
 *  on chain) or that has no limit, which the text says if it matters. A token
 *  that has to be read itself (a vault's) is given as a function. */
export const tokenAmount = (token: unknown, amount: unknown): Phrase =>
  new Phrase((module) =>
    readInTime(async () => {
      const address = await asked(token);
      if (!isToken(address)) return "tokens";
      const units = amount instanceof Num ? amount.truncBigInt() : amount;
      return typeof units === "bigint" && units < UNLIMITED
        ? (await tokenAmountFormatter(module, address, { compact: true }))(
            units,
          )
        : tokenLabel(module, address);
    }, "tokens"),
  );

/** Whether an amount has no limit: "approve unlimited USDC". */
export const isUnlimited = (amount: unknown): boolean => {
  const units = amount instanceof Num ? amount.truncBigInt() : amount;
  return typeof units === "bigint" && units >= UNLIMITED;
};

/** The symbol of a token, which may be a function that reads it. */
export const tokenSymbol = (token: unknown): Phrase =>
  new Phrase((module) =>
    readInTime(async () => {
      const address = await asked(token);
      return isToken(address) ? tokenLabel(module, address) : "a token";
    }, "a token"),
  );

/** "Gnosis". */
export const chainName = (id: number | bigint): Phrase =>
  new Phrase(() => outsideText(chainLabel(Number(id))));

/** `url` as the target of a markdown link, when it is a web address. */
function linkTarget(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { protocol, href } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") return undefined;
  return href.replace(
    /[()[\]<>\\`*|]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** A link to a web page, which a value is never by itself: the address whole,
 *  or `label`. Any other address gives a plain text. */
export const webLink = (url: string, label?: string): Phrase =>
  new Phrase(() => {
    const target = linkTarget(url);
    const text = outsideText(label ?? url);
    if (!target) return text;
    return label === undefined ? target : `[${text}](${target})`;
  });

/** A text that is not cleaned: what the user wrote in the script, or what the
 *  runtime says. Never a value. */
export const asWritten = (text: string): Phrase => new Phrase(() => text);

/** The name a call's signature gives it: "transfer" for
 *  "transfer(address,uint256)". */
export const functionName = (signature: unknown): string =>
  outsideText(
    String(signature)
      .replace(/^\s*function\s+/, "")
      .split("(")[0],
    64,
  );
