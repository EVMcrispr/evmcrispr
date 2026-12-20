import { type Address, isAddress, maxUint256 } from "viem";
import type { Module } from "../Module";
import type { Said } from "../types/report";
import {
  chainLabel,
  outsideText,
  tokenAmountFormatter,
  tokenLabel,
} from "./format";
import { Num } from "./Num";

type Read = (module: Module) => string | Promise<string>;

/** Text for an entry, made with `words` and its helpers: the only text
 *  besides a literal an entry takes. Read it with `readWords`. */
export class Words {
  readonly #read: Read;

  constructor(read: Read) {
    this.#read = read;
  }

  /** Its text: at once, unless it has something to read on chain. */
  static read(text: Words, module: Module): string | Promise<string> {
    return text.#read(module);
  }
}

/** A value for the words of a box: an address, a name, a number. One known
 *  only on chain, in a smart batch, has no text: `otherwise` stands for it. */
function known(value: unknown, otherwise: string): string {
  if (typeof value === "string") return outsideText(value);
  return typeof value === "bigint" ||
    typeof value === "number" ||
    value instanceof Num
    ? String(value)
    : otherwise;
}

/** The name a call's signature gives it: "transfer" for
 *  "transfer(address,uint256)". */
export const functionName = (signature: unknown): string =>
  outsideText(
    String(signature)
      .replace(/^\s*function\s+/, "")
      .split("(")[0],
    64,
  );

const isToken = (token: unknown): token is Address =>
  typeof token === "string" && isAddress(token);

/** The symbol of a token, for the words of an entry. */
const tokenText = async (module: Module, token: unknown): Promise<string> =>
  isToken(token) ? tokenLabel(module, token) : "a token";

/** "100 USDC", read when it is shown. An amount that is not a plain number
 *  ("max", one known only on chain) is left out: "USDC". */
function tokenAmountText(
  module: Module,
  token: unknown,
  amount: unknown,
): () => Promise<string> {
  return async () => {
    if (!isToken(token)) return "tokens";
    const units = amount instanceof Num ? amount.truncBigInt() : amount;
    return typeof units === "bigint" && units !== maxUint256
      ? (await tokenAmountFormatter(module, token, { compact: true }))(units)
      : tokenLabel(module, token);
  };
}

/** A value put in a text: cleaned, unless it is a text already. What is
 *  missing, or known only on chain, is left out. */
const piece =
  (value: unknown): Read =>
  (module) =>
    value instanceof Words
      ? Words.read(value, module)
      : typeof value === "boolean"
        ? String(value)
        : known(value, "");

const asked = (value: unknown) =>
  typeof value === "function" ? value() : value;

/** The pieces one after another, waiting only if one of them has to. */
const concat = (pieces: Read[]): Words =>
  new Words((module) => {
    const read = pieces.map((piece) => piece(module));
    return read.some((text) => typeof text !== "string")
      ? Promise.all(read).then((texts) => texts.join(""))
      : read.join("");
  });

const ours =
  (text: string): Read =>
  () =>
    text;

function template(strings: TemplateStringsArray, ...values: unknown[]): Words {
  return concat(
    strings.flatMap((text, i) =>
      i < values.length ? [ours(text), piece(values[i])] : [ours(text)],
    ),
  );
}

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

/**
 * Text for an entry. What the template says is ours and may hold markdown;
 * every value put in it is cleaned (`outsideText`), as someone else may
 * have written it. Addresses and hashes go in whole: the console shortens
 * them. It is read when it is shown, so it may name a token.
 *
 *     words`Bridge ${words.amount(token, value)} to ${words.chain(id)}`
 */
export const words = Object.assign(template, {
  /** "100 USDC"; "USDC" for an amount that is no plain number ("max", one
   *  known only on chain). A token that has to be read itself (a vault's)
   *  is given as a function. */
  amount: (token: unknown, value: unknown): Words =>
    new Words((module) =>
      readInTime(
        async () => tokenAmountText(module, await asked(token), value)(),
        "tokens",
      ),
    ),

  /** The symbol of a token, which may be a function that reads it. */
  token: (address: unknown): Words =>
    new Words((module) =>
      readInTime(
        async () => tokenText(module, await asked(address)),
        "a token",
      ),
    ),

  /** "Gnosis". */
  chain: (id: number | bigint): Words =>
    new Words(() => outsideText(chainLabel(Number(id)))),

  /** The value, or what stands for it when only the chain knows it. */
  or: <T extends string>(value: unknown, otherwise: Said<T>): Words =>
    new Words((module) =>
      value instanceof Words
        ? Words.read(value, module)
        : known(value, otherwise) || otherwise,
    ),

  /** A link to a web page; the label alone for any other address. */
  link: (label: string, url: string): Words =>
    new Words(() => {
      const target = linkTarget(url);
      const text = outsideText(label);
      return target ? `[${text}](${target})` : text;
    }),

  /** A text in the middle of another: it starts in lower case. */
  lower: (text: Words): Words =>
    new Words((module) => {
      const lower = (read: string) =>
        read.charAt(0).toLowerCase() + read.slice(1);
      const read = Words.read(text, module);
      return typeof read === "string" ? lower(read) : read.then(lower);
    }),

  /** Text of the script itself, as it is written: only for what the user
   *  wrote, never for a value. */
  script: (text: string): Words => new Words(() => text),

  /** A web address whole, which the console makes a link of. */
  url: (url: string): Words =>
    new Words(() => linkTarget(url) ?? outsideText(url)),

  /** "a, b and c". */
  join: (items: readonly unknown[], last: "and" | "or" = "and"): Words =>
    concat(
      items.flatMap((item, i) => {
        if (i === 0) return [piece(item)];
        const separator = i === items.length - 1 ? ` ${last} ` : ", ";
        return [ours(separator), piece(item)];
      }),
    ),
});

/** Longest a text waits for a name: it only decorates what is done. */
const WORDS_TIMEOUT = 3_000;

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
        timer = setTimeout(() => resolve(otherwise), WORDS_TIMEOUT);
      }),
    ]);
  } catch {
    return otherwise;
  } finally {
    clearTimeout(timer);
  }
}

/** The text to show: at once, unless it names something to be read on
 *  chain. A name that cannot be read has a stand-in, so this never fails. */
export const readWords = (
  text: Words | string,
  module: Module,
): string | Promise<string> =>
  typeof text === "string" ? text : Words.read(text, module);
