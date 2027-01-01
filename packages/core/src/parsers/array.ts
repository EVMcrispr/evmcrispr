import type { ArrayExpressionNode, Node } from "@evmcrispr/sdk";
import { NodeType } from "@evmcrispr/sdk";
import type { NodeParser } from "@evmcrispr/sdk/host";
import { buildParserError } from "@evmcrispr/sdk/host";
import {
  char,
  coroutine,
  lookAhead,
  possibly,
  recursiveParser,
} from "arcsecond";
import { argumentExpressionParser } from "./expression";
import { namedArgParser } from "./namedArg";

import {
  addNewError,
  createNodeLocation,
  locate,
  optionalMultilineWhitespace,
} from "./utils";

export const ARRAY_PARSER_ERROR = "ArrayParserError";

const isWord = (node: Node, word: string): boolean =>
  node.type === NodeType.Bareword && node.value === word;

/** Whether a list says what to take out of a value, as `[_ $]` in
 *  `@abi.decode(...)`: it has a `$` in it. */
const isLens = (elements: readonly Node[]): boolean =>
  elements.some(
    (el) =>
      isWord(el, "$") ||
      (el.type === NodeType.ArrayExpression &&
        isLens((el as ArrayExpressionNode).elements)),
  );

export const arrayExpressionParser: NodeParser<ArrayExpressionNode> =
  recursiveParser(() =>
    locate<ArrayExpressionNode>(
      coroutine((run) => {
        run(char("["));
        run(optionalMultilineWhitespace);

        const elements: ArrayExpressionNode["elements"] = [];
        while (!run(possibly(lookAhead(char("]"))))) {
          // `name:value` record entries — tried before the regular element
          // parsers so `a:1` doesn't get swallowed as a bareword.
          const elem =
            run(possibly(namedArgParser([char("]")]))) ??
            run(possibly(argumentExpressionParser([char("]")])));
          if (elem === null) break;
          elements.push(elem as ArrayExpressionNode["elements"][number]);
          run(optionalMultilineWhitespace);
        }

        run(char("]"));
        const skipped = elements.find((el) => isWord(el, "_"));
        if (skipped && !isLens(elements)) {
          const { line, col } = skipped.loc!.start;
          run(
            addNewError(
              `${ARRAY_PARSER_ERROR}(${line}:${col}): "_" skips a value that is assigned, and this list is a value`,
            ),
          );
        }
        return [elements];
      }).errorMap((err) =>
        buildParserError(
          err,
          ARRAY_PARSER_ERROR,
          'Expected "]" to close the array',
        ),
      ),
      ({
        data: { line, offset },
        index,
        result: [initialContext, [elements]],
      }) => ({
        type: NodeType.ArrayExpression,
        elements: elements as ArrayExpressionNode["elements"],
        loc: createNodeLocation(initialContext, { index, line, offset }),
      }),
    ),
  );
