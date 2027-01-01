/**
 * What a script is made of before its grammar: which characters are blanks,
 * where comments are, and which characters may not appear at all. The grammar
 * then reads a text with spaces for blanks and no comments, on the same lines
 * and at the same columns.
 */

/** Cannot be seen, or change the order in which text is shown: a reader could
 *  take the script for another one than what runs. First and last of each. */
const HIDDEN = [
  [0x0, 0x8],
  [0xb, 0xc],
  [0xe, 0x1f],
  [0x7f, 0x9f],
  [0xad],
  [0x34f],
  [0x61c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff],
  [0xffa0],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe0fff],
];
const HIDDEN_RE = new RegExp(
  `${HIDDEN.map(([first, last = first]) => `[\\u{${first.toString(16)}}-\\u{${last.toString(16)}}]`).join("|")}|\\r(?!\\n)`,
  "gu",
);

/** Emoji are joined with these, so strings and comments may hold them. */
const JOINERS = new Set(["\u{200d}", "\u{fe0f}"]);

const HEREDOC =
  /<<<([A-Z][A-Z0-9]*)[ \t]*\r?\n(?:[\s\S]*?\n)??\1(?![A-Za-z0-9_])/y;

/** A quote opens a string only where a value can start. */
const STARTS_VALUE = /[\s([{:]/;

/** The stretches of a script the grammar takes to the letter (strings and
 *  heredocs) and its comments, in order. */
function* stretches(
  script: string,
): Generator<{ start: number; end: number; comment: boolean }> {
  const special = /["'#<]/g;
  for (let m = special.exec(script); m; m = special.exec(script)) {
    const start = m.index;
    if (start > 0 && !STARTS_VALUE.test(script[start - 1])) continue;
    let end: number;
    const comment = m[0] === "#";
    if (comment) {
      end = start;
      while (end < script.length && script[end] !== "\n") end++;
      if (script[end - 1] === "\r" && end < script.length) end--;
    } else if (m[0] === "<") {
      HEREDOC.lastIndex = start;
      if (!HEREDOC.test(script)) continue;
      end = HEREDOC.lastIndex;
    } else {
      end = start + 1;
      while (end < script.length && script[end] !== m[0])
        end += script[end] === "\\" ? 2 : 1;
      // One that never closes is an error the grammar reports.
      if (end >= script.length) return;
      end++;
    }
    yield { start, end, comment };
    special.lastIndex = end;
  }
}

const utf8 = new TextEncoder();

function position(script: string, index: number): string {
  const lineStart = script.lastIndexOf("\n", index - 1) + 1;
  const line = script.slice(0, lineStart).split("\n").length;
  return `${line}:${utf8.encode(script.slice(lineStart, index)).length}`;
}

export interface HiddenCharacter {
  index: number;
  codePoint: number;
}

/** The characters of a script a reader cannot see. */
export function hiddenCharacters(script: string): HiddenCharacter[] {
  const found = [...script.matchAll(HIDDEN_RE)];
  if (!found.length) return [];
  const literal = [...stretches(script)];
  return found
    .filter(
      ({ 0: char, index }) =>
        !JOINERS.has(char) ||
        !literal.some(({ start, end }) => index > start && index < end),
    )
    .map(({ 0: char, index }) => ({
      index,
      codePoint: char.codePointAt(0) as number,
    }));
}

/** The text the grammar reads, and the errors of the characters. */
export function readable(script: string): { text: string; errors: string[] } {
  const text = script.replace(/^\u{feff}/u, "");
  const errors = hiddenCharacters(text).map(({ index, codePoint }) => {
    const code = codePoint.toString(16).toUpperCase().padStart(4, "0");
    return `HiddenCharacterError(${position(text, index)}): U+${code} is not allowed: it cannot be seen, or it changes how the text around it is shown. In a string, write \\u{${code}}`;
  });
  if (!/[#\t\u00a0]/.test(text)) return { text, errors };

  let out = "";
  let at = 0;
  // A non-breaking space is two bytes, and columns count bytes.
  const plain = (end: number) =>
    text
      .slice(at, end)
      .replace(/\t/g, " ")
      .replace(/\u00a0/g, "  ");
  for (const { start, end, comment } of stretches(text)) {
    let before = plain(start);
    if (comment) before = before.replace(/(?<! ) +$/, "");
    out += before;
    if (!comment) out += text.slice(start, end);
    at = end;
  }
  return { text: out + plain(text.length), errors };
}
