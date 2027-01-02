import type { BarewordNode } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type {
  EnclosingNodeParser,
  VariableIdentifierNode,
} from "@evmcrispr/sdk/host";
import { buildParserError, regex } from "@evmcrispr/sdk/host";
import type { Parser } from "arcsecond";
import {
  char,
  choice,
  coroutine,
  many1,
  possibly,
  recursiveParser,
  sequenceOf,
} from "arcsecond";
import { createNodeLocation, enclosingLookaheadParser, locate } from "../utils";

export const VARIABLE_PARSER_ERROR = "VariableParserError";

export const BAREWORD_PARSER_ERROR = "IdentifierParserError";

/** `$name!` is the variable `$name`, marked as live. */
export const liveName = (written: string): { value: string; live?: true } =>
  /[^$]!$/.test(written)
    ? { value: written.slice(0, -1), live: true }
    : { value: written };

export const variableIdentifierParser: EnclosingNodeParser<
  VariableIdentifierNode
> = (enclosingParsers = []) =>
  recursiveParser(() =>
    locate<VariableIdentifierNode>(
      sequenceOf([
        regex(/^\$(?:(?!::|--|\(|\)|\[|\]|\{|\}|,|\s).)+/),
        enclosingLookaheadParser(enclosingParsers),
      ]).errorMap((err) =>
        buildParserError(
          err,
          VARIABLE_PARSER_ERROR,
          'Expected a variable: "$" followed by a name (e.g. $myToken)',
        ),
      ),
      ({ data, index, result: [initialContext, [value]] }) => ({
        type: NodeType.VariableIdentifier,
        ...liveName(value as string),
        loc: createNodeLocation(initialContext, {
          line: data.line,
          index,
          offset: data.offset,
        }),
      }),
    ),
  );

// `<<<` opens a heredoc literal; keeping it out of barewords makes an
// unterminated heredoc a parse error instead of a silent bareword.
const identifierRegexParser = regex(
  /^(?:(?!::|--|#|,|\(|\[|\)|\]|\{|\}|@|\s|"|'|<<<).)+/,
);
const encloseIdentifierRegexParser = regex(
  /^(?:(?!::|--|#|\(|\[|\)|\]|-|\+|\/|\*|@|\s|'|").)+/,
);

const sequenceOf_ = (parsers: Parser<any, string, any>[]) =>
  sequenceOf(parsers).map((values) => values.join(""));

export const enclosedIdentifierParser: Parser<any, string, any> =
  recursiveParser(() =>
    many1(
      choice([
        sequenceOf_([char("("), possibly(enclosedIdentifierParser), char(")")]),
        sequenceOf_([char("["), possibly(enclosedIdentifierParser), char("]")]),
        encloseIdentifierRegexParser,
      ]),
    ).map((values) => values.filter((v) => !!v).join("")),
  );

export const barewordParser: EnclosingNodeParser<BarewordNode> = (
  enclosingParsers = [],
) =>
  recursiveParser(() =>
    locate<BarewordNode>(
      coroutine((run) => {
        const parts: string[] = run(
          many1(
            choice([
              sequenceOf_([
                char("("),
                possibly(enclosedIdentifierParser),
                char(")"),
              ]),
              sequenceOf_([
                char("["),
                possibly(enclosedIdentifierParser),
                char("]"),
              ]),
              identifierRegexParser,
            ]),
          ),
        );

        run(enclosingLookaheadParser(enclosingParsers));

        return [parts.filter((v) => !!v).join("")];
      }).errorMap((err) =>
        buildParserError(
          err,
          BAREWORD_PARSER_ERROR,
          "Expected an identifier (a bare word like token-manager)",
        ),
      ),
      ({ data, index, result: [initialContext, [value]] }) => ({
        type: NodeType.Bareword,
        value: value as BarewordNode["value"],
        loc: createNodeLocation(initialContext, {
          line: data.line,
          index,
          offset: data.offset,
        }),
      }),
    ),
  );
