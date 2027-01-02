/** What is open where the text ends. */
interface Open {
  close: string;
  /** A helper or a call that runs before the transaction, so it takes no
   *  live value: `@num(`, `::{`. */
  known: boolean;
}

export interface TextAtCursor {
  /** Ways to complete the text into a script that ends at the cursor. */
  scripts: string[];
  /** The cursor is inside something that takes no live value. */
  known: boolean;
}

/** What the last word is written of: a variable, a helper, a literal. */
const WORD = /[$@]?[\w.:-]*!?$/;
/** Values to stand for the one being written, as in `@ifElse!($x! ? |`. */
const STAND_INS = ["0", "", "0 : 0", "0 ? 0 : 0"];

/**
 * Closes what a script leaves open at the cursor, so that a half-written line
 * can be read. Undefined inside a string, a heredoc or a comment, or in the
 * name of an option.
 */
export function closeAtCursor(text: string): TextAtCursor | undefined {
  const open: Open[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const before = text.slice(0, i);
    const starts = i === 0 || /[\s([{]/.test(text[i - 1]);
    if (char === '"' || char === "'") {
      i++;
      while (i < text.length && text[i] !== char) i += text[i] === "\\" ? 2 : 1;
      if (i >= text.length) return undefined;
    } else if (char === "#" && starts) {
      i = text.indexOf("\n", i);
      if (i < 0) return undefined;
    } else if (text.startsWith("<<<", i)) {
      const tag = /^<<<([A-Z][A-Z0-9]*)/.exec(text.slice(i, i + 80))?.[1];
      if (!tag) continue;
      const end = new RegExp(`\\n${tag}(?![A-Za-z0-9_])`).exec(text.slice(i));
      if (!end) return undefined;
      i += end.index + tag.length;
    } else if (char === "(") {
      const line = before.slice(before.lastIndexOf("\n") + 1);
      const caller = /(?:@[\w.:-]+|::!?[\w-]+)(!?)$/.exec(line);
      const inValue = open.length > 0 && open.at(-1)?.close !== "\n)";
      if (caller)
        open.push({
          close: ")",
          known: !caller[1] && !caller[0].startsWith("::!"),
        });
      else if (!inValue && /(?:^|\s)!?$/.test(line))
        open.push({ close: "\n)", known: false });
      else open.push({ close: ")", known: false });
    } else if (char === "{")
      open.push({ close: "}", known: !/::!$|!::$/.test(before) });
    else if (char === "[") open.push({ close: "]", known: false });
    else if (char === ")" || char === "]" || char === "}") open.pop();
  }
  if (/(?:^|\s)--[\w-]*$/.test(text)) return undefined;

  const head = text.replace(WORD, "");
  const tail = open.map(({ close }) => close).reverse();
  const line = open.slice(open.findLastIndex((o) => o.close === "\n)") + 1);
  return {
    scripts: STAND_INS.map((value) => `${head}${value}${tail.join("")}`),
    known: line.some(({ known }) => known),
  };
}
