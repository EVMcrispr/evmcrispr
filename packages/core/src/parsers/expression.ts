import type { BarewordNode } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type {
  ArgumentExpressionNode,
  CommandArgExpressionNode,
  EnclosingNodeParser,
  NodeParser,
  NodeParserState,
} from "@evmcrispr/sdk/host";
import { buildParserError, regex } from "@evmcrispr/sdk/host";
import type { Err } from "arcsecond";
import {
  char,
  choice,
  coroutine,
  fail,
  lookAhead,
  Parser,
  possibly,
  recursiveParser,
} from "arcsecond";
import { arrayExpressionParser } from "./array";
import { blockExpressionParser } from "./block";

import { CALL_PARSER_ERROR, callExpressionParser } from "./call";
import { destructurePatternParser } from "./destructure";
import { helperFunctionParser } from "./helper";
import { namedArgParser } from "./namedArg";
import {
  barewordParser,
  primaryParser,
  variableIdentifierParser,
} from "./primaries";
import {
  createNodeLocation,
  locate,
  optionalMultilineWhitespace,
} from "./utils";

export const EXPRESSION_PARSER_ERROR_MSG =
  'Expected a value: a literal (1e18, 0x…, "text", true), $variable, ' +
  "@helper(...), [array], (block) or !(smart block)";

/** What is wrong with a call says more than that a value is expected. */
const expectedValue = (err: Err<string, NodeParserState>) =>
  err.error.startsWith(CALL_PARSER_ERROR)
    ? err.error
    : buildParserError(
        err,
        "ExpressionParserError",
        EXPRESSION_PARSER_ERROR_MSG,
      );

const stepsLeft = new WeakMap<DataView, number>();

/**
 * Of a script that is wrong, a part may be read again as something else, and
 * inside it another, twice as many times at every level. A right one takes
 * half a step for each character at most.
 */
function hasStepsLeft(text: DataView): boolean {
  const left = (stepsLeft.get(text) ?? 64 + 4 * text.byteLength) - 1;
  stepsLeft.set(text, left);
  return left >= 0;
}

const tooManySteps = fail("").errorMap((err) =>
  buildParserError(
    err as Err<string, NodeParserState>,
    "ExpressionParserError",
    "This cannot be read: check that each parenthesis and bracket is closed",
  ),
);

export const argumentExpressionParser: EnclosingNodeParser<
  ArgumentExpressionNode
> = (enclosingParsers = []) =>
  new Parser((state) =>
    state.isError
      ? state
      : (hasStepsLeft(state.dataView)
          ? choice([
              callExpressionParser,
              helperFunctionParser,
              destructurePatternParser,
              arrayExpressionParser,
              primaryParser(enclosingParsers),
              variableIdentifierParser(enclosingParsers),
              barewordParser(enclosingParsers),
            ]).errorMap(expectedValue)
          : tooManySteps
        ).p(state),
  );

export const expressionParser: EnclosingNodeParser<CommandArgExpressionNode> = (
  enclosingParsers = [],
) =>
  recursiveParser(() =>
    coroutine((run) => {
      if (run(possibly(lookAhead(regex(/^!\s+\(/)))))
        return run(
          fail("A smart block must start with adjacent !( characters"),
        );
      return run(
        choice([
          callExpressionParser,
          helperFunctionParser,
          blockExpressionParser,
          destructurePatternParser,
          arrayExpressionParser,
          primaryParser(enclosingParsers),
          variableIdentifierParser(enclosingParsers),
          barewordParser(enclosingParsers),
        ]),
      );
    }).errorMap(expectedValue),
  );

const parenToken = (c: "(" | ")") =>
  recursiveParser(() =>
    locate<BarewordNode>(
      char(c).map((v) => [v]),
      ({ data, index, result: [initialContext, [value]] }) => ({
        type: NodeType.Bareword,
        value: value as string,
        loc: createNodeLocation(initialContext, {
          line: data.line,
          index,
          offset: data.offset,
        }),
      }),
    ),
  );

export const argumentsParser: NodeParser<ArgumentExpressionNode[]> =
  recursiveParser(() =>
    coroutine((run) => {
      run(char("("));
      run(optionalMultilineWhitespace);

      const results: ArgumentExpressionNode[] = [];
      let depth = 0;

      if (run(possibly(char(")")))) return results;

      while (true) {
        const lp = run(possibly(parenToken("(")));
        if (lp) {
          results.push(lp);
          depth++;
          run(optionalMultilineWhitespace);
          continue;
        }

        if (run(possibly(lookAhead(char(")"))))) {
          if (depth > 0) {
            results.push(run(parenToken(")")));
            depth--;
            run(optionalMultilineWhitespace);
            continue;
          }
          run(char(")"));
          return results;
        }

        // `name:value` named args are only meaningful in helper parens (and
        // array literals) — try them before the regular expression parsers
        // so `opt:3` doesn't get swallowed as a bareword.
        const named = run(possibly(namedArgParser([char(")"), char("(")])));
        if (named) {
          results.push(named);
        } else {
          results.push(run(argumentExpressionParser([char(")"), char("(")])));
        }
        run(optionalMultilineWhitespace);
      }
    }),
  );
