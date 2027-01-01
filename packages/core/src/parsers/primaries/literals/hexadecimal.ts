import { NodeType } from "@evmcrispr/sdk";
import type {
  BytesLiteralNode,
  EnclosingNodeParser,
} from "@evmcrispr/sdk/host";
import { buildParserError, regex } from "@evmcrispr/sdk/host";
import { sequenceOf, succeedWith } from "arcsecond";
import {
  addNewError,
  createNodeLocation,
  currentContexDataParser,
  enclosingLookaheadParser,
  locate,
} from "../../utils";

export const HEXADECIMAL_PARSER_ERROR = "HexadecimalParserError";

/** Half a byte is missing, and which end it goes to cannot be told. */
const oddDigits = (values: [string, any] = ["", undefined]) =>
  values[0].length % 2 === 0
    ? succeedWith<any, string, any>(values)
    : currentContexDataParser.chain((end) =>
        addNewError(
          `${HEXADECIMAL_PARSER_ERROR}(${end!.line}:${end!.index - end!.offset - values[0].length}): ${values[0]} has an odd number of digits, and a byte is two: write 0x0${values[0].slice(2)}`,
        ).map(() => values),
      );

export const hexadecimalParser: EnclosingNodeParser<BytesLiteralNode> = (
  enclosingParsers = [],
) =>
  locate<BytesLiteralNode>(
    sequenceOf([
      regex(/^0x[0-9a-fA-F]+/),
      enclosingLookaheadParser(enclosingParsers),
    ])
      .chain(oddDigits)
      .errorMap((err) =>
        buildParserError(
          err,
          HEXADECIMAL_PARSER_ERROR,
          'Expected a hex value: "0x" followed by hex characters (e.g. 0xdeadbeef)',
        ),
      ),
    ({ data, index, result: [initialContext, [value]] }) => ({
      type: NodeType.BytesLiteral,
      value: value as BytesLiteralNode["value"],
      loc: createNodeLocation(initialContext, {
        line: data.line,
        index,
        offset: data.offset,
      }),
    }),
  );
