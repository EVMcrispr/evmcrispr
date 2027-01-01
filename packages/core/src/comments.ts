import type { Node } from "@evmcrispr/sdk";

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

/** A parameter named in a description: `$newOwner`, `$newOwner!`. */
const NAMED = /\$([\p{L}_][\p{L}\p{N}_-]*)!?/gu;

/** The name of a parameter as it is said: without what marks a live one. */
export const plainName = (name: string): string => name.replace(/!$/, "");

/** Splits `text` at the parameters it names, `names` being the plain ones: a
 *  text for what is written and `{ name }` for a parameter. A name that is no
 *  parameter stays in the text. */
export function namedIn(
  text: string,
  names: readonly string[],
): (string | { name: string; at: number; length: number })[] {
  const parts: (string | { name: string; at: number; length: number })[] = [];
  let from = 0;
  for (const match of text.matchAll(NAMED)) {
    let [written, name] = match;
    // "$first-$last": a name does not end with a dash, nor does "$fee-free"
    // name another parameter than `fee`.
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

/** A description where there are no values: `$newOwner` reads "newOwner". */
export const withoutMarks = (text: string, names: readonly string[]): string =>
  namedIn(text, names)
    .map((part) => (typeof part === "string" ? part : part.name))
    .join("");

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
