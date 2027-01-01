import type { Node } from "@evmcrispr/sdk";
import { namedIn } from "@evmcrispr/sdk/host";

const COMMENT_LINE = /^\s*#+(.*)$/;

/** The comment lines directly above a command: what describes a definition. */
export function commentAbove(
  lines: readonly string[],
  node: Node,
): string | undefined {
  const text: string[] = [];
  for (let i = (node.loc?.start.line ?? 1) - 2; i >= 0; i--) {
    const comment = COMMENT_LINE.exec(lines[i]);
    if (!comment) break;
    text.unshift(comment[1].trim());
  }
  return text.join("\n").trim() || undefined;
}

/** A name in a description. */
const NAMED = /\$([\p{L}_][\p{L}\p{N}_-]*)!?/gu;

/** The name of a parameter as it is said: without what marks a live one. */
export const plainName = (name: string): string => name.replace(/!$/, "");

/** A helper in a title, `@token:symbol($token)`, as it is written. */
export interface TitleHelper {
  helper: string;
  /** Without what is in its parentheses: "token:symbol". */
  called: string;
  at: number;
}

/** Not `@me`, nor an address of mail: a helper has its parentheses. */
const HELPER = /(?<![\p{L}\p{N}_@.])@((?:[a-zA-Z-]+:)?[a-zA-Z][\w.-]*!?)\(/gu;

/** Splits the title of a box, the first line of a description, at the helpers
 *  in it. One that is not closed stays in the text. */
export function helpersIn(title: string): (string | TitleHelper)[] {
  const parts: (string | TitleHelper)[] = [];
  let from = 0;
  for (const match of title.matchAll(HELPER)) {
    if (match.index < from) continue;
    const end = closing(title, match.index + match[0].length);
    if (end === undefined) continue;
    parts.push(title.slice(from, match.index), {
      helper: title.slice(match.index, end),
      called: match[1],
      at: match.index,
    });
    from = end;
  }
  parts.push(title.slice(from));
  return parts.filter((part) => part !== "");
}

/** Where the parenthesis opened before `from` ends, outside of quotes. */
function closing(text: string, from: number): number | undefined {
  let open = 1;
  let quote = "";
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") i++;
    else if (quote) quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if (char === "(") open++;
    else if (char === ")" && --open === 0) return i + 1;
  }
  return undefined;
}

/** The first branch of an `@orElse(...)`: a parameter or a helper. */
function firstOfOrElse(helper: string): string | undefined {
  const [, rest] = /^@(?:std:)?orElse\(\s*(.*)$/.exec(helper) ?? [];
  if (!rest) return undefined;
  const called = /^@[\w.:-]+\(/.exec(rest);
  return called
    ? rest.slice(0, closing(rest, called[0].length))
    : /^\$[\w-]+/.exec(rest)?.[0];
}

/** A description where there are no values: `$newOwner` reads "newOwner", a
 *  helper as the parameters it is given, and `@ifElse($on ? Approve : Revoke)`
 *  as "Approve or Revoke". `mark` writes the name of a parameter. */
export function withoutMarks(
  text: string,
  names: readonly string[],
  mark: (name: string) => string = (name) => name,
): string {
  const plain = (part: string) =>
    namedIn(part, names)
      .map((piece) => (typeof piece === "string" ? piece : mark(piece.name)))
      .join("");
  const [title, ...rest] = text.split("\n");
  const said = helpersIn(title).map((part) => {
    if (typeof part === "string") return plain(part);
    // What it says when it can is what describes it.
    const first = firstOfOrElse(part.helper);
    if (first) return withoutMarks(first, names, mark);
    const [, then, otherwise] =
      /^@(?:std:)?ifElse\([^?]*\s\?\s+([^?]*?)\s+:\s+([^?]*?)\s*\)$/.exec(
        part.helper,
      ) ?? [];
    if (then !== undefined)
      return plain(`${then} or ${otherwise}`.replace(/["']/g, ""));
    const given = new Set(
      namedIn(part.helper, names).flatMap((piece) =>
        typeof piece === "string" ? [] : [mark(piece.name)],
      ),
    );
    return [...given].join(", ") || part.helper;
  });
  return [said.join(""), ...rest.map(plain)].join("\n");
}

/** The names in the title of a definition (the first line of the comment
 *  above it) that are no parameters, with their place in the script. */
export function strangersIn(
  lines: readonly string[],
  node: Node,
  names: readonly string[],
): { name: string; line: number; col: number; length: number }[] {
  const text = commentAbove(lines, node);
  if (!text) return [];
  let line = (node.loc?.start.line ?? 1) - 1;
  while (COMMENT_LINE.test(lines[line - 2] ?? "")) line--;
  while (!COMMENT_LINE.exec(lines[line - 1])?.[1].trim()) line++;
  const found = [];
  let at = 0;
  for (const part of namedIn(lines[line - 1], names)) {
    if (typeof part !== "string") {
      at = part.at + part.length;
      continue;
    }
    for (const match of part.matchAll(NAMED))
      found.push({
        name: match[1],
        line,
        col: at + match.index,
        length: match[0].length,
      });
    at += part.length;
  }
  return found;
}
