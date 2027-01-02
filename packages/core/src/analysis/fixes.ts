import type { DiagnosticFix } from "../diagnostics";
import type { Site } from "./names";

/** The change that writes a `!` after a name in each of its places.
 *  Undefined when one of them is not found in the text. */
export function markFix(
  script: string,
  sites: readonly Site[],
): DiagnosticFix | undefined {
  const lines = script.split("\n");
  const edits = new Map<string, DiagnosticFix["edits"][number]>();
  for (const { at, name, after } of sites) {
    if (!at.loc) return undefined;
    const { start, end } = at.loc;
    const text = lines.slice(start.line - 1, end.line);
    text[text.length - 1] = text[text.length - 1].slice(0, end.col);
    const source = text.join("\n");
    const from = Math.max(start.col, after ? source.lastIndexOf(after) : 0);
    const written = new RegExp(`\\$${name.slice(1)}(?![\\w-])`, "g");
    written.lastIndex = from;
    const found = written.exec(source);
    if (!found) return undefined;
    const before = source.slice(0, found.index + found[0].length).split("\n");
    const endCol = before[before.length - 1].length;
    // `$x::!{...}` is written `$x!::{...}`: the mark moves.
    const moves = lines[start.line + before.length - 2].startsWith(
      "::!",
      endCol,
    );
    const edit = {
      line: start.line + before.length - 1,
      col: endCol - name.length,
      endCol: endCol + (moves ? 3 : 0),
      text: `${name}!${moves ? "::" : ""}`,
    };
    edits.set(`${edit.line}:${edit.col}`, edit);
  }
  const [first] = sites;
  if (!first) return undefined;
  const { size } = edits;
  return {
    title: `Write ${first.name}!${size > 1 ? ` in its ${size} places` : ""}`,
    edits: [...edits.values()],
  };
}
