import type { CommandExpressionNode } from "@evmcrispr/sdk";
import { ErrorException } from "@evmcrispr/sdk";
import type { NodeParserState } from "@evmcrispr/sdk/host";
import { coroutine, Parser, setData, updateParserState } from "arcsecond";
import { EvmlAST } from "../EvmlAST";
import { readable } from "./characters";
import { commandExpressionParser } from "./command";
import { liftOutputs } from "./outputs";
import { type Place, referenceReader } from "./reference";
import {
  addNewError,
  createParserState,
  lineOrError,
  linesParser,
} from "./utils";

export const scriptParser: Parser<EvmlAST, string, NodeParserState> = coroutine(
  (run) => {
    run(setData<any, string, NodeParserState>(createParserState()));
    const lines: CommandExpressionNode[] = run(
      linesParser(commandExpressionParser),
    );
    for (const error of liftOutputs(lines)) run(addNewError(error));
    return new EvmlAST(lines);
  },
);

const oneLine = lineOrError(commandExpressionParser);

/** `scriptParser`, with the parser of the reference implementation for the
 *  commands without errors. */
const fastScriptParser: Parser<EvmlAST, string, NodeParserState> = new Parser(
  (state) => {
    const { buffer, byteOffset, byteLength } = state.dataView;
    const lines: CommandExpressionNode[] = [];
    let at = updateParserState(
      { ...state, data: createParserState() },
      null,
      0,
    ) as Parameters<typeof oneLine.p>[0];
    try {
      const read = referenceReader(
        new Uint8Array(buffer, byteOffset, byteLength),
      );
      if (!read) return scriptParser.p(state);
      for (let place: Place | null = [0, 1, 0]; place; ) {
        const { body, stop } = read(place);
        for (const command of body) lines.push(command);
        if (!stop) break;
        const [index, line, offset] = stop;
        at = oneLine.p({ ...at, index, data: { ...at.data, line, offset } });
        const command = at.result as CommandExpressionNode | null;
        if (command) lines.push(command);
        place = [at.index, at.data.line, at.data.offset];
      }
    } catch {
      return scriptParser.p(state);
    }
    at = {
      ...at,
      data: { ...at.data, errors: [...at.data.errors, ...liftOutputs(lines)] },
    };
    return updateParserState(at, new EvmlAST(lines), byteLength);
  },
);

const ERROR_POSITION_RE = /^\w+\((\d+):(\d+)/;
const COMMA_HINT =
  "arguments are space-separated in EVML; remove the comma (commas only belong inside quoted strings)";

/** Newcomers separate arguments with commas (`@get(a, b)`, `[1, 2]`); the
 *  resulting errors point at the failing token, not the comma, so a generic
 *  "expected a value" message hides the actual mistake. When the token at an
 *  error's position contains a bare comma, append a targeted hint. Quoted
 *  tokens are exempt — commas are legal inside strings, and an unclosed
 *  quote is a different mistake. */
const withCommaHint = (script: string) => {
  // Split once for all the errors of a script, and only if it has any.
  let lines: string[] | undefined;
  return (error: string): string => {
    const m = error.match(ERROR_POSITION_RE);
    if (!m) return error;
    lines ??= script.split(/\r?\n/);
    const line = lines[Number(m[1]) - 1] ?? "";
    const token = line.slice(Number(m[2])).match(/^\S*/)?.[0] ?? "";
    if (!token.includes(",") || /^["']/.test(token)) return error;
    return `${error} — ${COMMA_HINT}`;
  };
};

/** The scripts parsed last, by their text. A keystroke has the same text
 *  parsed by every tool that reads it (diagnostics, hover, completions,
 *  auto-import): they share one tree, which none of them writes to. */
const parsed = new Map<string, { ast: EvmlAST; errors: string[] }>();
const PARSED_KEPT = 8;

export const parseScript = (
  script: string,
): { ast: EvmlAST; errors: string[] } => {
  const known = parsed.get(script);
  if (known) return { ast: known.ast, errors: [...known.errors] };

  const { text, errors } = readable(script);
  let res: ReturnType<typeof fastScriptParser.run>;
  try {
    res = fastScriptParser.run(text);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new ErrorException("The script is nested too deeply to be read");
  }

  if (res.isError) {
    throw new ErrorException(
      `An error occurred while parsing script: ${res.error}`,
    );
  }

  const result = {
    ast: res.result,
    errors: [...errors, ...res.data.errors.map(withCommaHint(text))],
  };
  if (parsed.size >= PARSED_KEPT)
    parsed.delete(parsed.keys().next().value as string);
  parsed.set(script, result);
  return { ast: result.ast, errors: [...result.errors] };
};
