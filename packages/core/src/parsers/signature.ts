import type { Node, SignatureNode } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type { NodeParser, NodeParserState } from "@evmcrispr/sdk/host";
import { regex } from "@evmcrispr/sdk/host";
import {
  char,
  choice,
  coroutine,
  either,
  fail,
  getData,
  lookAhead,
  Parser,
  possibly,
  recursiveParser,
  sequenceOf,
  setData,
  updateError,
  updateParserState,
} from "arcsecond";
import { argumentExpressionParser } from "./expression";
import {
  addNewError,
  createNodeLocation,
  currentContexDataParser,
  endOfLine,
  locate,
  optionalMultilineWhitespace,
  optionalWhitespace,
  whitespace,
} from "./utils";

export const SIGNATURE_PARSER_ERROR = "SignatureParserError";

type ByteAt = (index: number) => string;
type State = Parameters<Parser<unknown, string, NodeParserState>["p"]>[0];

const bytesOf =
  (state: State): ByteAt =>
  (i) =>
    i < state.dataView.byteLength
      ? String.fromCharCode(state.dataView.getUint8(i))
      : "";

/** Where a type that starts at `from` ends: `number`, `uint256[2][]`,
 *  `(address,uint8)[]`. */
function typeEnd(at: ByteAt, from: number): number | undefined {
  if (!/[a-zA-Z(]/.test(at(from))) return undefined;
  let depth = 0;
  let i = from;
  for (;;) {
    const c = at(i);
    if (c === "(") depth++;
    else if (c === ")" && depth > 0) depth--;
    else if (c === "[") {
      let end = i + 1;
      while (/[0-9]/.test(at(end))) end++;
      if (at(end) !== "]") break;
      i = end;
    } else if (!/[\w-]/.test(c) && !(c === "," && depth > 0)) break;
    i++;
  }
  return depth === 0 && /^[\s=\]]?$/.test(at(i)) ? i : undefined;
}

const typeParser: Parser<string, string, NodeParserState> = new Parser(
  (state) => {
    if (state.isError) return state;
    const at = bytesOf(state);
    const end = typeEnd(at, state.index);
    if (end === undefined)
      return updateError(
        state,
        "after the `:` comes a type: number, address, bool, string, bytes, uint256, uint256[], (address,uint256), helper...",
      );
    let text = "";
    for (let i = state.index; i < end; i++) text += at(i);
    return updateParserState(state, text, end);
  },
);

/** Past the `]` that closes the list, or the end of its line without one, to
 *  read on after a signature that is wrong. */
const skipped: Parser<null, string, NodeParserState> = recursiveParser(() =>
  coroutine((run) => {
    const { end, lines, start } = run(
      new Parser<
        { end: number; lines: number; start?: number },
        string,
        NodeParserState
      >((state) => {
        const at = bytesOf(state);
        let depth = 0;
        let lines = 0;
        let start: number | undefined;
        let line = state.index;
        for (let i = state.index; at(i); i++) {
          if (at(i) === "\n") {
            if (!lines) line = i;
            lines++;
            start = i + 1;
          } else if (at(i) === "[") depth++;
          else if (at(i) === "]" && --depth === 0)
            return updateParserState(
              state,
              { end: i + 1, lines, start },
              i + 1,
            );
        }
        while (!lines && at(line)) line++;
        return updateParserState(state, { end: line, lines: 0 }, line);
      }),
    );
    void end;
    const data = run(getData);
    run(
      setData({
        ...data,
        line: data.line + lines,
        offset: start ?? data.offset,
      } as NodeParserState),
    );
    return null;
  }),
);

interface Item {
  written: string;
  name: string;
  of?: Node;
  value?: Node;
}

const nameParser = regex(
  /^(?:--|\.\.\.)?[a-zA-Z][a-zA-Z0-9-]*(?<!-)!?:/,
).errorMap(
  () =>
    "expected a parameter with its type, such as `amount: number`, `--fee: number = 1` or `...xs: address`",
);

const wordParser = regex(/^[a-zA-Z][a-zA-Z0-9-]*(?<!-) +(?=[a-zA-Z])/);

const itemParser: Parser<Item, string, NodeParserState> = recursiveParser(() =>
  coroutine((run) => {
    const [, prefix, name, mark] = /^(--|\.\.\.)?([a-zA-Z0-9-]+)(!?):$/.exec(
      run(nameParser) as string,
    )!;
    run(optionalWhitespace);
    const type: string = run(typeParser);
    const of: Node | undefined =
      run(possibly(regex(/^ +of +(?=[$@0])/))) !== null
        ? run(argumentExpressionParser([char("]")]))
        : undefined;
    const has = run(possibly(regex(/^ *= */))) !== null;
    const value: Node | undefined = has
      ? run(argumentExpressionParser([char("]")]))
      : undefined;
    const wrong = (why: string) => run(fail(why));
    if (prefix === "--") {
      if (mark) wrong(`an option takes no live value: write --${name}`);
      if (type === "helper") wrong(`an option is not a helper: --${name}`);
      if (!value)
        wrong(
          `an option has a value for when it is not given: --${name}: ${type} = ...`,
        );
      return { written: `[--${name}: ${type}]`, name, of, value };
    }
    if (type === "helper") {
      if (prefix || mark || value)
        wrong(`a helper is given as it is: write ${name}: helper`);
      return { written: `@${name}`, name, of };
    }
    const written = `$${name}${mark}: ${type}`;
    if (prefix) {
      if (value) wrong(`...${name} is an empty list when nothing is given`);
      return { written: `...${written}`, name, of };
    }
    return { written: value ? `[${written}]` : written, name, of, value };
  }),
);

/** The type of the result: a type that another argument, the body, follows. */
const resultParser: Parser<string, string, NodeParserState> = sequenceOf([
  whitespace,
  typeParser,
  lookAhead(sequenceOf([whitespace, regex(/^[^\r\n]/)])),
]).map(([, type]) => type as string);

/**
 * `[amount!: number  fee: number = 1  --to: address = @me] number`, what a
 * definition takes and gives. Its `value` is the same as text, the form in
 * which a signature is also written between quotes, without the defaults.
 */
const listParser: NodeParser<SignatureNode> = recursiveParser(() =>
  locate<SignatureNode>(
    coroutine((run) => {
      run(char("["));
      run(optionalMultilineWhitespace);
      const items: (Item & Pick<Node, "loc">)[] = [];
      while (run(possibly(char("]"))) === null) {
        // `to who: address`, a word of the call.
        const before = run(currentContexDataParser);
        const word: string | null = run(possibly(wordParser));
        if (word) {
          const name = word.trimEnd();
          items.push({
            written: `$${name}: keyword`,
            name,
            loc: createNodeLocation(before, {
              ...before,
              index: before.index + name.length,
            }),
          });
        }
        const start = run(currentContexDataParser);
        const item = run(itemParser);
        if (word && !/^[$@]/.test(item.written))
          run(
            fail(
              `the word "${word.trimEnd()}" is always written, so ${item.name} is always given: it has no default, and is no option nor list`,
            ),
          );
        const end = run(currentContexDataParser);
        items.push({ ...item, loc: createNodeLocation(start, end) });
        if (
          run(possibly(lookAhead(choice([regex(/^[\] ]/), endOfLine])))) ===
          null
        )
          run(fail('Expected "]" to close the signature'));
        run(optionalMultilineWhitespace);
      }
      const result: string | null = run(possibly(resultParser));
      return [items, result];
    }),
    ({
      data: { line, offset },
      index,
      result: [initialContext, [items, result]],
    }) => {
      const written = items as (Item & Pick<Node, "loc">)[];
      return {
        type: NodeType.Signature,
        value: [
          ...written.map((item) => item.written),
          ...(result ? [`-> ${result}`] : []),
        ].join(" "),
        params: written.map(({ name, of, value, loc }) => ({
          name,
          ...(of ? { of } : {}),
          ...(value ? { value } : {}),
          loc,
        })),
        loc: createNodeLocation(initialContext, { index, line, offset }),
      } as SignatureNode;
    },
  ),
);

/** As `listParser`, and one that is wrong is an error of the script and not of
 *  the lines after it. */
export const signatureParser: NodeParser<SignatureNode> = recursiveParser(() =>
  coroutine((run) => {
    const start = run(currentContexDataParser);
    const read: { isError: boolean; value: any } = run(either(listParser));
    if (!read.isError) return read.value;
    run(
      addNewError(
        `${SIGNATURE_PARSER_ERROR}(${start.line}:${start.index - start.offset}): ${read.value}`,
      ),
    );
    run(skipped);
    return {
      type: NodeType.Signature,
      value: "",
      params: [],
      loc: createNodeLocation(start, run(currentContexDataParser)),
    };
  }),
);
