import type { Data } from "@evmcrispr/sdk";
import {
  asNum,
  defineHelper,
  ErrorException,
  isString,
  Num,
  text,
  unwrap,
} from "@evmcrispr/sdk";
import { formatUnits } from "viem";
import type Http from "..";

interface TemplateEntry {
  key: string;
  children?: TemplateEntry[];
  /** `key: number`: its numbers go without quotes. */
  plain?: boolean;
}

function parseTemplate(src: string): TemplateEntry[] {
  const s = src.trim();
  if (!s.startsWith("{") || !s.endsWith("}")) {
    throw new ErrorException("@json.format: template must be wrapped in { }");
  }
  return parseEntries(s.slice(1, -1));
}

function parseEntries(src: string): TemplateEntry[] {
  const entries: TemplateEntry[] = [];
  let i = 0;

  while (i < src.length) {
    while (i < src.length && (src[i] === " " || src[i] === ",")) i++;
    if (i >= src.length) break;

    let keyEnd = i;
    while (
      keyEnd < src.length &&
      src[keyEnd] !== "," &&
      src[keyEnd] !== ":" &&
      src[keyEnd] !== " "
    ) {
      keyEnd++;
    }
    const key = src.slice(i, keyEnd).trim();
    if (!key) break;
    i = keyEnd;

    while (i < src.length && src[i] === " ") i++;

    if (i < src.length && src[i] === ":") {
      i++;
      while (i < src.length && src[i] === " ") i++;
      if (src[i] !== "{") {
        const [type] = /^[^\s,]*/.exec(src.slice(i))!;
        if (type !== "number") {
          throw new ErrorException(
            `@json.format: expected \`number\` or '{' after "${key}:"${type && `, got "${type}"`}`,
          );
        }
        entries.push({ key, plain: true });
        i += type.length;
        continue;
      }
      const close = findMatchingBrace(src, i);
      const children = parseEntries(src.slice(i + 1, close));
      entries.push({ key, children });
      i = close + 1;
    } else {
      entries.push({ key });
    }
  }
  return entries;
}

function findMatchingBrace(src: string, openIdx: number): number {
  let depth = 1;
  let i = openIdx + 1;
  while (i < src.length && depth > 0) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
    i++;
  }
  if (depth !== 0) {
    throw new ErrorException("@json.format: unmatched '{' in template");
  }
  return i - 1;
}

/** A number goes between quotes: an amount in base units does not fit the
 *  number of most JSON readers, which would round it. */
function toJson(key: string, value: Data): string {
  if (value instanceof Num) return JSON.stringify(toPlainJson(key, value));
  if (typeof value === "bigint" || typeof value === "number")
    return `"${value}"`;
  if (Array.isArray(value))
    return `[${value.map((item) => toJson(key, item)).join(",")}]`;
  return JSON.stringify(unwrap(value)) ?? "null";
}

/** The value of a `key: number`, with every digit: what reads it decides
 *  whether it can hold them. */
function toPlainJson(key: string, value: Data): string {
  if (Array.isArray(value))
    return `[${value.map((item) => toPlainJson(key, item)).join(",")}]`;
  const num = asNum(value);
  if (!num) {
    throw new ErrorException(
      `@json.format: "${key}" must be a number, got ${isString(value) ? `the text "${value}": convert it with \`@num(...)\`` : value}`,
    );
  }
  // A fraction ends when its denominator is made of twos and fives only, and
  // it has as many decimals as the more frequent of the two.
  let rest = num.den;
  const count = (factor: bigint): number => {
    let times = 0;
    for (; rest % factor === 0n; rest /= factor) times++;
    return times;
  };
  const decimals = Math.max(count(2n), count(5n));
  if (rest !== 1n) {
    throw new ErrorException(
      `@json.format: "${key}" has decimals that never end (${num}…): round it, as in \`@floor(...)\``,
    );
  }
  return formatUnits((num.num * 10n ** BigInt(decimals)) / num.den, decimals);
}

function buildObject(entries: TemplateEntry[], values: Data[]): string {
  if (values.length !== entries.length) {
    throw new ErrorException(
      `@json.format: expected ${entries.length} value${entries.length === 1 ? "" : "s"} but got ${values.length}`,
    );
  }

  const fields = new Map<string, string>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const val = values[i];
    if (fields.has(entry.key))
      throw new ErrorException(`@json.format: duplicate key "${entry.key}"`);

    if (entry.children) {
      if (!Array.isArray(val)) {
        throw new ErrorException(
          `@json.format: value for nested key "${entry.key}" must be an array`,
        );
      }
      fields.set(entry.key, buildObject(entry.children, val));
    } else {
      fields.set(
        entry.key,
        entry.plain ? toPlainJson(entry.key, val) : toJson(entry.key, val),
      );
    }
  }
  return `{${[...fields].map(([key, value]) => `${JSON.stringify(key)}:${value}`).join(",")}}`;
}

export default defineHelper({
  name: "json.format",
  description:
    "Construct a JSON string from a template and an array of values.",
  returnType: "string",
  args: [
    {
      name: "template",
      type: "string",
      description:
        "Brace-wrapped template listing JSON object keys; `key: number` writes a number without quotes",
    },
    {
      name: "values",
      type: "array",
      description: "Values to substitute into template",
    },
  ],
  async run(_: Http, { template: { value: template }, values }) {
    const entries = parseTemplate(String(template));
    return text(buildObject(entries, values));
  },
});
